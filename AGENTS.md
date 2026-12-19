# Flavorithm

Use Node >=24. Run `npm ci` locally (installs Husky outside production), `npm install` for dependency changes and `npm ci --ignore-scripts` in CI, Security, Publish container and Docker. Pre-commit only formats staged files with Prettier. Use `npm run format` for the repository.

## Verification order

1. `npm run format:check`
2. `npm run check` checks Svelte warnings, TypeScript, shell portability (`.husky/pre-commit`, `deploy/skynet/*.sh`, `scripts/verify-shell-scripts.mjs`), GitHub policy (`.github/dependabot.yml`, `.github/workflows/*.yml`, `scripts/verify-github-configs.mjs`) and image digests (`Dockerfile`, Skynet updater and Compose via `scripts/verify-container-pins.mjs`).
3. `npm test` with `TZ=UTC`, then `npm run test:tz` for `TZ=Pacific/Honolulu`, `TZ=Asia/Tokyo` and `TZ=Pacific/Kiritimati`. Focus with `npm test -- tests/<file>.test.ts`, a directory or `--test-name-pattern="<pattern>"`. Defaults are 30s and up to four workers (`--test-concurrency=<n>`).
4. `npx svelte-kit sync && node scripts/project-svelte-for-codeql.mjs` generates disposable TypeScript in `codeql-svelte/src/` before CodeQL initialization.
5. `npm run build` after any build input change. Smoke, SSO and browser checks require fresh `build/handler.js`.
6. `npm run test:smoke` checks production routes on ephemeral loopback ports with in-memory storage. Run unprefixed as in `.github/workflows/ci.yml` before `docker build`.
7. `npm run test:sso` tests proxy and offline HTTPS OIDC sequentially. Run unprefixed as in `.github/workflows/ci.yml` before `docker build`.
8. `docker build --tag flavorithm:ci .` and `docker build --file deploy/skynet/Dockerfile.updater --tag flavorithm-updater:ci deploy/skynet` — verify the production and Skynet updater container image builds (requires a running Docker daemon); after the host `npm run test:smoke` and `npm run test:sso` checks pass, CI (`.github/workflows/ci.yml`) and Publish container also run `npm run readiness` and run `npm run test:smoke` and `npm run test:sso` against hardened `local`, `proxy`, and `oidc` production containers via `FLAVORITHM_SMOKE_URL` (in Publish container, gating `sha-<commit>` before `docker login ghcr.io` and `docker push` run with bounded retries on transient registry errors), and CI smoke-tests `deploy/skynet/update.sh` inside a hardened `flavorithm-updater:ci` container without mounting `/var/run/docker.sock`.
9. `npm run test:browser` and `npm run test:voice-browser` require Chrome or Chromium (override with `CHROME_BIN`).
10. `npm audit --audit-level=high` checks the full lockfile including bundled and dev dependencies.

## Environment

- Set `FLAVORITHM_SMOKE_URL` to target a running container instead of local builds. Match its `GET /auth/meta` mode.
- Docker availability: environments without a running Docker daemon cannot run `docker build --tag flavorithm:ci .`, `docker build --file deploy/skynet/Dockerfile.updater --tag flavorithm-updater:ci deploy/skynet`, or hardened container checks.
- Network access is required for `npm audit --audit-level=high` and `npm run catalog:update`. The latter rewrites `src/lib/server/compatible-provider-endpoints.ts` from models.dev. Review credential destinations and repeat steps 1–3, then rebuild before smoke tests.
