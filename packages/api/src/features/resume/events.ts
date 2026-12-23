import { EventEmitter, on } from "node:events";
import { getPool } from "@reactive-resume/db/client";
import { getCoordination } from "@reactive-resume/db/coordination";
import { getRedis, redisKey } from "@reactive-resume/db/redis";

const RESUME_UPDATED_CHANNEL = "resume_updated";
const resumeMutationNames = new Set(["sync", "create", "update", "patch", "lock", "password", "delete"] as const);

type PgNotification = {
	channel?: string | undefined;
	payload?: string | undefined;
};

export type ResumeUpdatedEvent = {
	type: "resume.updated";
	resumeId: string;
	userId: string;
	updatedAt: string;
	mutation: "sync" | "create" | "update" | "patch" | "lock" | "password" | "delete";
};

type SubscribeResumeUpdatedInput = {
	resumeId: string;
	userId: string;
	signal?: AbortSignal;
};

function isResumeUpdatedEvent(value: unknown): value is ResumeUpdatedEvent {
	if (!value || typeof value !== "object") return false;

	const event = value as Partial<ResumeUpdatedEvent>;
	return (
		event.type === "resume.updated" &&
		typeof event.resumeId === "string" &&
		typeof event.userId === "string" &&
		typeof event.updatedAt === "string" &&
		typeof event.mutation === "string" &&
		resumeMutationNames.has(event.mutation as ResumeUpdatedEvent["mutation"])
	);
}

export async function publishResumeUpdated(event: ResumeUpdatedEvent | ResumeUpdatedEvent[]) {
	if (Array.isArray(event)) {
		if (event.length === 0) return;
		// Platform subscriptions use a per-resume channel. Each publish still has to address that channel.
		if (getCoordination()) {
			const sent = await Promise.allSettled(event.map(publishResumeUpdated));
			const failure = sent.find((result) => result.status === "rejected");
			if (failure) throw failure.reason;
			return;
		}
		const payloads = event.map((row) => JSON.stringify(row));
		const redis = getRedis();
		if (redis) {
			const pipeline = redis.pipeline();
			const channel = redisKey(RESUME_UPDATED_CHANNEL);
			for (const payload of payloads) pipeline.publish(channel, payload);
			const failure = (await pipeline.exec())?.find(([error]) => error !== null);
			if (failure) throw failure[0];
			return;
		}
		// One round trip, still one distinct notification per changed resume for existing listeners.
		await getPool().query("SELECT pg_notify($1, payload) FROM unnest($2::text[]) AS notices(payload)", [
			RESUME_UPDATED_CHANNEL,
			payloads,
		]);
		return;
	}
	const shared = getCoordination();
	if (shared) return shared.publish(redisKey(RESUME_UPDATED_CHANNEL, event.resumeId), JSON.stringify(event));
	const redis = getRedis();
	if (redis) {
		await redis.publish(redisKey(RESUME_UPDATED_CHANNEL), JSON.stringify(event));
		return;
	}
	await getPool().query("SELECT pg_notify($1, $2)", [RESUME_UPDATED_CHANNEL, JSON.stringify(event)]);
}

// The feed is shared across accounts. Use an unambiguous pair, including for IDs with separators.
const eventName = ({ userId, resumeId }: SubscribeResumeUpdatedInput) => JSON.stringify([userId, resumeId]);

function readEvent(payload: string | undefined) {
	if (!payload) return undefined;
	try {
		const event = JSON.parse(payload) as unknown;
		if (isResumeUpdatedEvent(event)) return event;
	} catch {
		// Ignore malformed notifications; the refetch path is invalidation-only.
	}
	return undefined;
}

const isAbort = (error: unknown, signal?: AbortSignal) =>
	Boolean(signal?.aborted && (error === signal.reason || (error instanceof Error && error.name === "AbortError")));
const asReleaseError = (error: unknown) => (error instanceof Error ? error : true);

/** Races a promise against an abort signal, removing the abort listener as soon as the promise settles. */
function raceSignal<T>(promise: Promise<T>, signal?: AbortSignal, onAbort?: (reason: unknown) => void): Promise<T> {
	if (!signal) return promise;
	if (signal.aborted) {
		onAbort?.(signal.reason);
		promise.catch(() => {});
		return Promise.reject(signal.reason);
	}
	return new Promise<T>((resolve, reject) => {
		const abortHandler = () => {
			onAbort?.(signal.reason);
			reject(signal.reason);
		};
		signal.addEventListener("abort", abortHandler, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener("abort", abortHandler);
				resolve(value);
			},
			(error) => {
				signal.removeEventListener("abort", abortHandler);
				reject(error);
			},
		);
	});
}

type Upstream = { close(error?: unknown): Promise<void> | void };
/**
 * Opens the one upstream connection a feed reads from. Calling `fail` ends the feed for every subscriber. `signal`
 * aborts when the feed ends, so a connect that may hang can stop early; one that resolves late is closed by the feed.
 */
type ConnectUpstream = (
	emit: (payload: string | undefined) => void,
	fail: (error: unknown) => void,
	signal: AbortSignal,
) => Promise<Upstream>;
type Feed = {
	events: EventEmitter;
	ready: Promise<unknown>;
	cancel: AbortController;
	open?: Upstream;
	subscribers: number;
	ended: boolean;
};

type FeedOwner = ReturnType<typeof getPool> | NonNullable<ReturnType<typeof getRedis>>;

// One feed per pool or Redis client, so all open subscriptions in a process share one connection. A connection per
// subscription let open builder tabs check out the whole database pool and starve every other query.
const feeds = new WeakMap<FeedOwner, Feed>();

async function endFeed(owner: FeedOwner, feed: Feed, error?: unknown) {
	if (feed.ended) return;
	feed.ended = true;
	if (feeds.get(owner) === feed) feeds.delete(owner);
	feed.cancel.abort(error);
	// Subscribers end with the error, so clients reconnect and the next subscription opens a fresh connection.
	if (error !== undefined && feed.events.listenerCount("error") > 0) feed.events.emit("error", error);
	await feed.open?.close(error);
}

function joinFeed(owner: FeedOwner, connect: ConnectUpstream): Feed {
	const existing = feeds.get(owner);
	if (existing) {
		existing.subscribers += 1;
		return existing;
	}
	const feed: Feed = {
		events: new EventEmitter().setMaxListeners(0),
		ready: Promise.resolve(),
		cancel: new AbortController(),
		subscribers: 1,
		ended: false,
	};
	const fail = (error: unknown) => void endFeed(owner, feed, error).catch(() => {});
	// Parse once. An unrelated save must never enter a slow subscriber's iterator queue.
	const dispatch = (payload: string | undefined) => {
		const event = readEvent(payload);
		if (event) feed.events.emit(eventName(event), event);
	};
	feed.ready = connect(dispatch, fail, feed.cancel.signal).then((upstream) => {
		// The feed ended while this connection was still opening.
		if (feed.ended) return upstream.close();
		feed.open = upstream;
	});
	feed.ready.catch(fail);
	feeds.set(owner, feed);
	return feed;
}

async function* readFeed(owner: FeedOwner, connect: ConnectUpstream, subscription: SubscribeResumeUpdatedInput) {
	const { signal } = subscription;
	if (signal?.aborted) return;
	const feed = joinFeed(owner, connect);
	// `on` queues payloads from now on, so none that arrive while connecting are lost. It rethrows the feed's
	// "error" event and ends with an AbortError when the signal aborts.
	const payloads = on(feed.events, eventName(subscription), signal ? { signal } : {});
	try {
		// A feed that never connects still ends when the caller goes away.
		await raceSignal(feed.ready, signal);
		if (signal?.aborted) return;
		for await (const [event] of payloads) {
			if (signal?.aborted) return;
			// Each tab receives its own value, even when two are editing the same résumé.
			yield { ...(event as ResumeUpdatedEvent) };
		}
	} catch (error) {
		if (!isAbort(error, signal)) throw error;
	} finally {
		await payloads.return?.();
		feed.subscribers -= 1;
		if (feed.subscribers === 0) await endFeed(owner, feed);
	}
}

const listenOnPostgres =
	(pool: ReturnType<typeof getPool>): ConnectUpstream =>
	async (emit, fail, signal) => {
		const clientPromise = pool.connect();
		const client = await raceSignal(clientPromise, signal, () => {
			clientPromise.then((c) => c.release(true)).catch(() => {});
		});
		const onNotification = (notification: PgNotification) => {
			if (notification.channel === RESUME_UPDATED_CHANNEL) emit(notification.payload);
		};
		const detach = () => {
			client.off("notification", onNotification);
			client.off("error", fail);
		};
		client.on("notification", onNotification);
		client.on("error", fail);
		try {
			await raceSignal(client.query(`LISTEN ${RESUME_UPDATED_CHANNEL}`), signal);
		} catch (error) {
			detach();
			client.release(asReleaseError(error));
			throw error;
		}
		return {
			async close(error) {
				// A broken connection is discarded rather than returned to the pool.
				let releaseError = error === undefined ? undefined : asReleaseError(error);
				if (releaseError === undefined) {
					try {
						await client.query(`UNLISTEN ${RESUME_UPDATED_CHANNEL}`);
					} catch (unlistenError) {
						releaseError = asReleaseError(unlistenError);
					}
				}
				detach();
				client.release(releaseError);
			},
		};
	};

const subscribeOnRedis =
	(redis: NonNullable<ReturnType<typeof getRedis>>): ConnectUpstream =>
	async (emit, fail, signal) => {
		// A subscribed Redis connection can't run other commands, so the feed owns a duplicate.
		const subscriber = redis.duplicate({ commandTimeout: 5_000 });
		const channel = redisKey(RESUME_UPDATED_CHANNEL);
		const onMessage = (messageChannel: string, payload: string) => {
			if (messageChannel === channel) emit(payload);
		};
		const close = () => {
			subscriber.off("message", onMessage);
			subscriber.off("error", fail);
			// Closing the duplicate unsubscribes.
			subscriber.disconnect();
		};
		subscriber.on("message", onMessage);
		subscriber.on("error", fail);
		try {
			// A subscribe that never connects still ends when the feed does.
			await raceSignal(subscriber.subscribe(channel), signal);
		} catch (error) {
			close();
			throw error;
		}
		return { close };
	};

export async function* subscribeResumeUpdated(subscription: SubscribeResumeUpdatedInput) {
	const { signal, resumeId, userId } = subscription;
	if (signal?.aborted) return;
	const shared = getCoordination();
	if (shared) {
		for await (const payload of shared.subscribe(redisKey(RESUME_UPDATED_CHANNEL, resumeId), signal)) {
			const event = readEvent(payload);
			if (signal?.aborted) return;
			if (event && event.resumeId === resumeId && event.userId === userId) yield event;
		}
		return;
	}
	const redis = getRedis();
	if (redis) return yield* readFeed(redis, subscribeOnRedis(redis), subscription);
	const pool = getPool();
	yield* readFeed(pool, listenOnPostgres(pool), subscription);
}
