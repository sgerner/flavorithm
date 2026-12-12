# GitHub automation

CI (`.github/workflows/ci.yml`) checks Svelte and TypeScript (service worker, Node modules, `server.mjs`, and scripts), offline `.husky/pre-commit`, POSIX `deploy/skynet/*.sh`, workflow `run:` shell syntax and portability checks, and container image `@sha256:` digest pinning across `Dockerfile`, `deploy/skynet/Dockerfile.updater`, and `deploy/skynet/compose.override.yml` (`npm run check`), tests (pinning the full `npm test` suite to `TZ=UTC` and running `npm run test:tz` to discover and execute date-sensitive suites in fresh processes under `TZ=Pacific/Honolulu`, `TZ=Asia/Tokyo`, and `TZ=Pacific/Kiritimati`), and the production build. It runs host `npm run test:smoke` and `npm run test:sso` (covering both `proxy` and `oidc` modes) against `./build/handler.js` before `docker build`, builds the production and updater containers (`flavorithm:ci` and `flavorithm-updater:ci`), smoke-tests the hardened `flavorithm:ci` production container in `local`, `proxy`, and `oidc` modes via `FLAVORITHM_SMOKE_URL`, and runs a hardened `deploy/skynet/update.sh` smoke test inside `flavorithm-updater:ci` on pushes and pull requests. Separate TypeScript configs exclude DOM types from Node and server modules. Runs use Ubuntu 24.04 and Node 24, have a 20-minute timeout, and cancel superseded pull-request runs while letting `main`, manual, and scheduled runs finish. Workflows pin GitHub Actions to full 40-character commit SHAs with `# vX.Y.Z` version comments.

Dependabot checks npm packages, GitHub Actions, `Dockerfile`,
`deploy/skynet/Dockerfile.updater`, and `deploy/skynet/compose.override.yml`
weekly. `Dockerfile` pins a single shared `base` stage to an exact Node.js
version tag and `@sha256:` digest (matching `deploy/skynet/Dockerfile.updater`
and external images in `deploy/skynet/compose.override.yml`), enforced offline
by `npm run check` (`scripts/verify-container-pins.mjs`). Minor and patch `prettier*`
updates are isolated in a `formatters` group, other minor and patch npm updates
share `compatible-updates`, and major npm updates remain separate for review.
GitHub Actions updates in `.github/dependabot.yml` open weekly grouped pull
requests to update those pinned commit SHAs and version comments. Dependency
updates run the same CI as other pull requests. GitHub's Dependabot alerts and
automated security-fix pull requests should also be enabled in repository
settings. GitGuardian already checks this repository for secrets.

The Security workflow runs CodeQL for JavaScript/TypeScript and Actions, plus
a full lockfile dependency audit (including bundled dependencies), on pull
requests, main pushes, and weekly. Because CodeQL's `build-mode: none`
extractor omits `.svelte` files, the `codeql` job sets up Node 24, runs
`npm ci --ignore-scripts` and `npx svelte-kit sync`, and executes
`node scripts/project-svelte-for-codeql.mjs` before `github/codeql-action/init`
to project every `src/**/*.svelte` component into disposable unminified
TypeScript modules under `codeql-svelte/src/` for client-side taint analysis. CodeQL results appear under GitHub's Security tab.
The audit fails for high or critical vulnerabilities across the full lockfile.

After both the CI and Security push runs on main succeed for a commit, Publish
container checks that the commit tag is not already in GitHub Container
Registry, checks out that exact verified commit, sets up Node 24 with
`npm ci --ignore-scripts`, rebuilds the image, verifies it with hardened
container checks, and publishes:

```text
ghcr.io/sgerner/flavorithm:sha-<full-commit-sha>
```

A read-only gate job checks workflow status and existing registry manifests
first, retrying transient GitHub API and registry failures with bounded backoff;
only the publish job receives package write permission. Before logging in or
pushing, `publish` runs `npm run readiness` inside the rebuilt `sha-<commit>`
image and executes `npm run test:smoke` and `npm run test:sso` against hardened
`local`, `proxy`, and `oidc` containers via `FLAVORITHM_SMOKE_URL` (skipping a
redundant host build). If a
pre-push check fails, `EXIT` traps print container logs, clean up disposable
containers and volumes, and abort before `docker push` so GHCR never records a
broken `sha-<commit>` tag. Once verified, `publish` authenticates with
`--password-stdin`, logs out of `ghcr.io` on `EXIT`, retries transient
`docker login ghcr.io` and `docker push` errors up to three times with bounded
exponential backoff, and fails immediately on permanent `401`, `403`, or
`denied` errors. Top-level concurrency routes ineligible runs (failed, fork,
pull-request, scheduled, manual CI or Security `workflow_run` events, and
non-`main` or empty-SHA dispatches) into isolated per-run concurrency groups so
skipped runs cannot cancel or evict queued `main` releases, and job conditionals
skip the gate runner on those events as defense in depth so non-push CI and
Security runs cannot trigger publication. To recover a missed
`main` release, `Publish container` can be dispatched manually on `main` with a
full 40-character `commit_sha`; the gate verifies that the commit is on `main`
(`identical` or `behind`), has passing CI and Security `push` runs on `main`,
and does not already exist in GHCR before exporting the verified SHA to
`publish`. Per-commit concurrency for qualifying runs and commit tags avoid
duplicate pushes or a delayed run overwriting a newer release tag. The workflow
uses the built-in
GITHUB_TOKEN, so no registry password needs to be configured. Package visibility
and access are controlled separately in GitHub Packages; publishing does not
make a package public.

The Skynet deployment continues to use its existing source updater and health
check rollback described in [Docker deployment](docker-deployment.md).
Publishing a registry image does not deploy it to Skynet. Sidecar image updates
in `deploy/skynet/compose.override.yml` and `deploy/skynet/Dockerfile.updater`
require manual pulls or `--build` recreates on Skynet (for example,
`up -d --build flavorithm-updater`) because `deploy/skynet/update.sh` rebuilds
and restarts only `flavorithm`.

Workflow and Dependabot files take effect after they are reviewed and merged
to the default branch. These workflows do not merge dependency PRs or perform
unattended host configuration changes.
