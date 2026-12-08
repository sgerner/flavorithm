# Development

## Environment and dependencies

- Requires Node.js 24 or newer (`>=24.0.0`, matching `package.json` and CI).
- Run `npm ci` locally for clean, reproducible installs, or `npm install` when adding or updating dependencies; CI, Security, Publish container, and Docker builds run `npm ci --ignore-scripts` to skip lifecycle scripts.
- Local `npm ci` (outside `NODE_ENV=production`) runs the `prepare` script to initialize Husky hooks automatically.
- `.husky/pre-commit` runs `npx lint-staged` to format staged files with Prettier only; it intentionally skips static and test checks to keep commits fast, so run the verification commands below before pushing.
- Run `npm run format` to format the repository with Prettier, or `npm run format:check` to check formatting without modifying files.

## CI and security verification

Run checks in this order so build artifacts exist and stay current before smoke tests execute:

1. `npm run format:check` — check Prettier formatting without changing files.
2. `npm run check` — sync SvelteKit types, run `svelte-check --fail-on-warnings` (fails on Svelte warnings), typecheck `src/service-worker.ts`, server TypeScript modules (`tsconfig.server.json`), `server.mjs`, and `scripts/**/*.mjs` (including `scripts/project-svelte-for-codeql.mjs`) under Node 24 types without DOM globals, syntax- and POSIX-portability-check `.husky/pre-commit` and `deploy/skynet/*.sh` (`sh -n` and `scripts/verify-shell-scripts.mjs`), and validate `.github/dependabot.yml` and `.github/workflows/*.yml` YAML, workflow `run:` shell syntax/portability, and CI/Dependabot policies offline.
3. `npm test` — run unit and integration tests recursively across `tests/**/*.test.ts` with a default 30-second timeout (`--test-timeout=30000`) and bounded worker concurrency (capped at 4 workers by default via `--test-concurrency`, overrideable with `npm test -- --test-concurrency=<n>`); pass `npm test -- tests/<file>.test.ts`, `npm test -- tests/<dir>`, or `npm test -- --test-name-pattern="<pattern>"` for fast targeted local checks. CI pins the full suite to `TZ=UTC` and verifies date-sensitive suites under `TZ=Pacific/Honolulu`, `TZ=Asia/Tokyo`, and `TZ=Pacific/Kiritimati` (for example, `TZ=Pacific/Honolulu npm test -- tests/domain.test.ts tests/planner.test.ts`).
4. `npx svelte-kit sync && node scripts/project-svelte-for-codeql.mjs` — sync SvelteKit route and `$app` types, then project every `src/**/*.svelte` component into disposable unminified TypeScript modules under `codeql-svelte/src/` (ignored by Git, Prettier, and Docker) just as the Security workflow does before initializing CodeQL.
5. `npm run build` — build the production SvelteKit Node adapter (`build/handler.js`); fails on application Svelte warnings and Vite bundler warnings.
6. `npm run test:smoke` — verify `./build/handler.js` exists and is fresh, bind `server.mjs` on ephemeral `127.0.0.1` loopback ports against an in-memory database (or target a running container via `FLAVORITHM_SMOKE_URL`, skipping local `build/` checks), and smoke-test production HTTP routes (run unprefixed on the host in `.github/workflows/ci.yml` right after `npm run build` and before `docker build`).
7. `npm run test:sso` — verify `./build/handler.js` exists and is fresh, bind `server.mjs` sequentially on ephemeral `127.0.0.1` loopback ports in both `proxy` and `oidc` modes (using an embedded offline HTTPS OIDC provider, or target a running container via `FLAVORITHM_SMOKE_URL`, skipping local `build/` checks and matching `GET /auth/meta`), and smoke-test SSO (`proxy` and `oidc`) authentication (run unprefixed on the host in `.github/workflows/ci.yml` before `docker build`).
8. `docker build --tag flavorithm:ci .` and `docker build --file deploy/skynet/Dockerfile.updater --tag flavorithm-updater:ci deploy/skynet` — verify the production and Skynet updater container image builds (requires a running Docker daemon); after the host `npm run test:smoke` and `npm run test:sso` checks pass, CI (`.github/workflows/ci.yml`) and Publish container also run `npm run readiness` and run `npm run test:smoke` and `npm run test:sso` against hardened `local`, `proxy`, and `oidc` production containers via `FLAVORITHM_SMOKE_URL` (in Publish container, gating `sha-<commit>` before `docker login ghcr.io` and `docker push` run with bounded retries on transient registry errors), and CI smoke-tests `deploy/skynet/update.sh` inside a hardened `flavorithm-updater:ci` container without mounting `/var/run/docker.sock`.
9. `npm audit --audit-level=high` — audit the full lockfile (including bundled dependencies) for high or critical vulnerabilities as run in the Security workflow (requires network access to reach the npm registry; the CI, Security, and Publish container workflows all run `npm ci --ignore-scripts`).

### Notes and edge cases

- Rebuild after edits: editing build inputs (`src/`, `static/`, `package.json`, `package-lock.json`, `vite.config.ts`, `tsconfig.json`, or `tsconfig.service-worker.json`) after `npm run build` leaves stale output in `build/`; local `npm run test:smoke` and `npm run test:sso` runs fail fast when `./build/handler.js` is missing or stale, so re-run `npm run build` first.
- Catalog snapshot updates: running `npm run catalog:update` fetches `https://models.dev/api.json` and rewrites `src/lib/server/compatible-provider-endpoints.ts`; review the credential-destination diff and run `npm run format:check`, `npm run check`, and `npm test` (plus `npm run build` before smoke tests) to match CI.
- Docker availability: environments without a running Docker daemon cannot run `docker build --tag flavorithm:ci .`, `docker build --file deploy/skynet/Dockerfile.updater --tag flavorithm-updater:ci deploy/skynet`, or hardened container checks.
- Network availability: offline environments cannot reach the npm registry during `npm audit --audit-level=high` or `models.dev` during `npm run catalog:update`.
