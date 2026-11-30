# Development

## Environment and dependencies

- Requires Node.js 24 or newer (`>=24.0.0`, matching `package.json` and CI).
- Run `npm ci` locally for clean, reproducible installs, or `npm install` when adding or updating dependencies; CI and Docker builds run `npm ci --ignore-scripts` to skip lifecycle scripts.
- Local `npm ci` (outside `NODE_ENV=production`) runs the `prepare` script to initialize Husky hooks automatically.
- `.husky/pre-commit` runs `npx lint-staged` to format staged files with Prettier only; it intentionally skips static and test checks to keep commits fast, so run the verification commands below before pushing.
- Run `npm run format` to format the repository with Prettier, or `npm run format:check` to check formatting without modifying files.

## CI and security verification

`main` is protected by strict up-to-date repository rulesets requiring `verify`, `codeql`, and `audit` with no bypass actors, and `pull_request` CI runs `node scripts/verify-pr-freshness.mjs` to ensure `HEAD`'s first parent matches live `refs/heads/main`. Before running verification or opening/updating a pull request, confirm your branch includes the latest `origin/main` commit (and rebase onto `origin/main` if `main` has advanced):

0. `git fetch origin main && git merge-base --is-ancestor origin/main HEAD` — verify the branch is up to date with `origin/main` (if this fails, run `git rebase origin/main` and re-run the checks below).

Run checks in this order so build artifacts exist and stay current before smoke tests execute:

1. `npm run format:check` — check Prettier formatting without changing files.
2. `npm run check` — sync SvelteKit types, run `svelte-check --fail-on-warnings` (fails on Svelte warnings), and typecheck `src/service-worker.ts`, `server.mjs`, and `scripts/*.mjs` under Node 24 types.
3. `npm test` — run unit and integration tests recursively across `tests/**/*.test.ts` (including `tests/pr-freshness.test.ts`) with a default 30-second timeout (`--test-timeout=30000`); pass `npm test -- tests/<file>.test.ts` or `npm test -- --test-name-pattern="<pattern>"` for fast targeted local checks.
4. `npm run build` — build the production SvelteKit Node adapter (`build/handler.js`); fails on application Svelte warnings.
5. `npm run test:smoke` — verify `./build/handler.js` exists and is fresh, bind `server.mjs` on ephemeral `127.0.0.1` loopback ports against an in-memory database (or target a running container via `FLAVORITHM_SMOKE_URL`, skipping local `build/` checks), and smoke-test production HTTP routes.
6. `npm run test:sso` — verify `./build/handler.js` exists and is fresh, bind `server.mjs` on an ephemeral `127.0.0.1` loopback port (or target a running container via `FLAVORITHM_SMOKE_URL`, skipping local `build/` checks), and smoke-test SSO and trusted-proxy authentication.
7. `docker build --tag flavorithm:ci .` — verify the production container image build (requires a running Docker daemon); CI also runs `npm run readiness` and runs `npm run test:smoke` and `npm run test:sso` against hardened `flavorithm:ci` containers via `FLAVORITHM_SMOKE_URL`.
8. `npm audit --audit-level=high` — audit the full lockfile (including bundled dependencies) for high or critical vulnerabilities as run in the Security workflow (requires network access to reach the npm registry; both the CI and Security workflows run `npm ci --ignore-scripts`).

### Notes and edge cases

- Rebase after `main` advances: because open pull requests are not queued via `merge_group`, each `main` merge requires rebasing or updating remaining pull-request branches and re-running checks against the updated base.
- Rebuild after edits: editing build inputs (`src/`, `static/`, `package.json`, `package-lock.json`, `vite.config.ts`, `tsconfig.json`, or `tsconfig.service-worker.json`) after `npm run build` leaves stale output in `build/`; local `npm run test:smoke` and `npm run test:sso` runs fail fast when `./build/handler.js` is missing or stale, so re-run `npm run build` first.
- Docker availability: environments without a running Docker daemon cannot run `docker build --tag flavorithm:ci .`.
- Network and GitHub credentials: offline or credential-less sandboxes cannot run `git fetch origin main`, reach the npm registry during `npm audit --audit-level=high`, or query live GitHub refs via `scripts/verify-pr-freshness.mjs` without `GITHUB_TOKEN` (`tests/pr-freshness.test.ts` exercises freshness checks locally against a mock HTTP server).
