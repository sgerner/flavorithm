# Development

## Environment and dependencies

- Requires Node.js 24 or newer (`>=24.0.0`, matching `package.json` and CI).
- Run `npm ci` locally for clean, reproducible installs, or `npm install` when adding or updating dependencies; CI, Security, Publish container, and Docker builds run `npm ci --ignore-scripts` to skip lifecycle scripts.
- Local `npm ci` (outside `NODE_ENV=production`) runs the `prepare` script to initialize Husky hooks automatically.
- `.husky/pre-commit` runs `npx lint-staged` to format staged files with Prettier only; it intentionally skips static and test checks to keep commits fast, so run the verification commands below before pushing.
- Run `npm run format` to format the repository with Prettier, or `npm run format:check` to check formatting without modifying files.

## CI and security verification

Before pushing, run the checks in `.github/workflows/ci.yml` and the Security workflow. For a full local verification, run `npm run format:check`, `npm run check`, `npm test`, `npx svelte-kit sync && node scripts/project-svelte-for-codeql.mjs`, `npm run build`, `npm run test:smoke`, `npm run test:sso`, both Docker builds from CI, and `npm audit --audit-level=high`. Build before smoke tests so artifacts are current. Docker checks require a running daemon; the audit requires network access.

### Notes and edge cases

- Rebuild after edits: editing build inputs (`src/`, `static/`, `package.json`, `package-lock.json`, `vite.config.ts`, `tsconfig.json`, or `tsconfig.service-worker.json`) after `npm run build` leaves stale output in `build/`; local `npm run test:smoke` and `npm run test:sso` runs fail fast when `./build/handler.js` is missing or stale, so re-run `npm run build` first.
- Catalog snapshot updates: running `npm run catalog:update` fetches `https://models.dev/api.json` and rewrites `src/lib/server/compatible-provider-endpoints.ts`; review the credential-destination diff and run `npm run format:check`, `npm run check`, and `npm test` (plus `npm run build` before smoke tests) to match CI.
- Docker availability: environments without a running Docker daemon cannot run `docker build --tag flavorithm:ci .`, `docker build --file deploy/skynet/Dockerfile.updater --tag flavorithm-updater:ci deploy/skynet`, or hardened container checks.
- Network availability: offline environments cannot reach the npm registry during `npm audit --audit-level=high` or `models.dev` during `npm run catalog:update`.
