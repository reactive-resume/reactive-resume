import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrate } from "drizzle-orm/node-postgres/migrator";

// Kit RC5+ requires the folder to sort after both snapshot parents. Drizzle v1 identifies
// applied migrations by folder name, so the old name would replay CREATE TABLE on upgrade.
const previousName = "20261101043047_rx110_create_request";
const currentName = "20261101090001_rx110_create_request";

async function reconcileCreateRequest(db: NodePgDatabase, migrationsFolder: string) {
	// Drizzle creates the ledger on fresh installs and upgrades pre-v1 ledgers itself.
	const columns = await db.execute<{ column_name: string }>(sql`
		SELECT column_name FROM information_schema.columns
		WHERE table_schema = 'drizzle' AND table_name = '__drizzle_migrations' AND column_name = 'name'
	`);
	if (!columns.rows.length) return;

	const { rows } = await db.execute<{ name: string; hash: string }>(sql`
		SELECT name, hash FROM drizzle.__drizzle_migrations WHERE name IN (${previousName}, ${currentName})
	`);
	const previous = rows.find((row) => row.name === previousName);
	if (!previous) return;
	if (rows.length !== 1)
		throw new Error("Ambiguous migration history for rx110_create_request. Check the Drizzle ledger.");

	const replacement = readMigrationFiles({ migrationsFolder }).find((migration) => migration.name === currentName);
	if (!replacement || replacement.hash !== previous.hash) {
		throw new Error("Cannot rename rx110_create_request: the applied SQL hash differs from the migration on disk.");
	}

	await db.execute(sql`
		UPDATE drizzle.__drizzle_migrations SET name = ${currentName} WHERE name = ${previousName}
	`);
}

export async function migrateDatabase(db: NodePgDatabase, migrationsFolder: string) {
	await db.transaction(async (tx) => {
		// Share the original startup lock with older servers and the CLI. Roll back the rename
		// together with pending SQL, and release the lock even when a migration fails.
		await tx.execute(sql`SELECT pg_advisory_xact_lock(721830451)`);
		// A waiting ALTER queues every later query on its table. Let startup retry promptly.
		await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
		await reconcileCreateRequest(tx, migrationsFolder);
		await migrate(tx, { migrationsFolder });
	});
}
