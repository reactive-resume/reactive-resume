# syntax=docker/dockerfile:1.20

# Base image only; pnpm self-manages to the `packageManager` version in package.json.
ARG PNPM_VERSION=12.14.0
ARG NODE_VERSION=26

FROM ghcr.io/pnpm/pnpm:${PNPM_VERSION} AS deps

ARG NODE_VERSION
ENV VP_GIT_HOOKS=0

RUN pnpm runtime set node ${NODE_VERSION} -g --config.store-dir=/pnpm/runtime-store

WORKDIR /app

# Source edits leave the dependency layer reusable. Include the tooling workspace for build prerequisites.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --parents package.json apps/*/package.json packages/*/package.json tooling/package.json ./
COPY patches ./patches
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store,sharing=locked \
    pnpm --filter reactive-resume --filter 'web...' --filter 'server...' --filter '@reactive-resume/tooling...' \
    install --frozen-lockfile

FROM deps AS builder
COPY . .
ARG TARGETARCH
RUN --mount=type=cache,id=vp-task-cache-${TARGETARCH},target=/app/node_modules/.vite/task-cache,sharing=locked \
    pnpm exec vp run --filter web --filter server bundle
# Brotli copies of the web app's text files and WASM, which the server sends to browsers that accept brotli.
RUN node tooling/docker/precompress.mjs apps/web/dist

FROM builder AS runtime-deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store,sharing=locked \
    pnpm --filter server deploy --prod /prod/server

FROM node:${NODE_VERSION}-slim AS runtime

ARG APP_REVISION
ENV APP_REVISION=${APP_REVISION}

LABEL maintainer="amruthpillai"
LABEL org.opencontainers.image.licenses="MIT"
LABEL org.opencontainers.image.title="Reactive Resume"
LABEL org.opencontainers.image.description="A free and open-source resume builder."
LABEL org.opencontainers.image.vendor="Amruth Pillai"
LABEL org.opencontainers.image.url="https://rxresu.me"
LABEL org.opencontainers.image.documentation="https://docs.rxresu.me"
LABEL org.opencontainers.image.source="https://github.com/reactive-resume/reactive-resume"

ENV NODE_ENV="production" \
    PORT=3000 \
    LOCAL_STORAGE_PATH=/app/data

WORKDIR /app

RUN mkdir -p /app/apps/server /app/apps/web /app/data && chown node:node /app/data

COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --from=runtime-deps --chown=node:node /prod/server/package.json ./apps/server/package.json
COPY --from=runtime-deps --chown=node:node /prod/server/node_modules ./apps/server/node_modules
COPY --from=builder --chown=node:node /app/apps/web/dist ./apps/web/dist
COPY --from=builder --chown=node:node /app/apps/web/dist-prerender ./apps/web/dist-prerender
COPY --from=builder --chown=node:node /app/apps/server/dist ./apps/server/dist
COPY --chown=node:node migrations ./migrations
COPY --chmod=755 apps/server/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

WORKDIR /app

# Starts as root only so Cloudron can fix its root-owned data directory; the app always runs as `node`.
# Run with `--user node` (or Kubernetes `runAsUser: 1000`) to skip that step.
ENTRYPOINT ["docker-entrypoint.sh"]

EXPOSE 3000/tcp
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT ?? 3000}/api/health`).then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1));"]

CMD ["node", "apps/server/dist/index.mjs"]
