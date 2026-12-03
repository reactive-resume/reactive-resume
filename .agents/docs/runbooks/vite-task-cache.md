# Vite Task cache

The project-local Vite+ CLI stores task results under `node_modules/.vite/task-cache`. Bundles and their generation tasks use cache settings in the workspace `vite.config.ts` files. Typechecks opt in with `vp run --cache`. Tests run against the current environment and test databases on each invocation.

CI restores the Vite Task cache after dependency installation. GitHub Actions keys keep runner platforms, jobs, and test suites separate. A rerun of the same commit reuses the saved entry. A new commit can restore the latest entry for its job and suite. Vite Task validates command inputs and restores artifacts. The pnpm store cache still supplies dependencies.

The Docker builder mounts the same relative cache directory, with a separate cache for each architecture. Local BuildKit and the persistent Blacksmith builders reuse the mount. Standard GitHub runners use the GitHub Actions BuildKit layer cache. The runtime image uses the production dependencies from `pnpm deploy`.

To inspect cache hits locally, run the same command twice. Use `--no-cache` for a fresh run or `vp cache clean` to clear the local cache.

```sh
pnpm exec vp run --filter web --filter server bundle
pnpm exec vp run --filter web --filter server --dry-run bundle
pnpm exec vp run --last-details
```
