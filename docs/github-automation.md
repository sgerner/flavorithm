# GitHub automation

CI checks Svelte/TypeScript types (including the service worker, `server.mjs`,
and `scripts/*.mjs`), unit tests, the production build, the container build, and
both HTTP and SSO smoke tests against the hardened `flavorithm:ci` container on
pushes and pull requests. On `pull_request` runs, CI first executes
`scripts/verify-pr-freshness.mjs` with read-only `GITHUB_TOKEN` access and
`persist-credentials: false` to compare the first parent of `HEAD`
(`git cat-file -p HEAD` on `refs/pull/<number>/merge`) against live
`refs/heads/main` via the GitHub API, failing fast if `main` has advanced since
the merge ref was created or re-run. Runs use Ubuntu 24.04 and Node 24, have a
20-minute timeout, isolate concurrency groups by `github.event_name`, and cancel
superseded pull-request runs while letting `main`, manual, and scheduled runs
finish. Workflows pin GitHub Actions to full 40-character commit SHAs with
`# vX.Y.Z` version comments.

To block stale merges on personal or organization GitHub accounts without
requiring GitHub Merge Queue (`merge_group`), configure an active repository
branch ruleset targeting `refs/heads/main` with an empty bypass list (so rules
apply to administrators as well):

- Restrict branch deletions and block force pushes.
- Require a pull request before merging.
- Enable **Require status checks to pass before merging** and **Require branches
  to be up to date before merging** (strict status checks), requiring the
  GitHub Actions `verify`, `codeql`, and `audit` checks.

Because this setup enforces strict base freshness without a merge queue, merging
one pull request into `main` marks other open pull requests out of date; update
or rebase each remaining pull request onto `main` so checks run against the new
base before merging.

Dependabot checks npm packages, GitHub Actions, `Dockerfile`,
`deploy/skynet/Dockerfile.updater`, and `deploy/skynet/compose.override.yml`
weekly. Minor and patch `prettier*`
updates are isolated in a `formatters` group, other minor and patch npm updates
share `compatible-updates`, and major npm updates remain separate for review.
GitHub Actions updates in `.github/dependabot.yml` open weekly grouped pull
requests to update those pinned commit SHAs and version comments. Dependency
updates run the same CI as other pull requests. GitHub's Dependabot alerts and
automated security-fix pull requests should also be enabled in repository
settings. GitGuardian already checks this repository for secrets.

The Security workflow runs CodeQL for JavaScript/TypeScript and Actions, plus
a full lockfile dependency audit (including bundled dependencies), on pull
requests, main pushes, and weekly, using `github.event_name`-scoped concurrency
keys so scheduled or pull-request runs never cancel `main` push checks. Because
CodeQL's `build-mode: none` extractor omits `.svelte` files, the `codeql` job
sets up Node 24, runs `npm ci --ignore-scripts`, and executes
`node scripts/project-svelte-for-codeql.mjs` before `github/codeql-action/init`
to project every `src/**/*.svelte` component into disposable unminified
TypeScript modules under `codeql-svelte/src/` for client-side taint analysis.
CodeQL results appear under GitHub's Security tab. The audit fails for high or
critical vulnerabilities across the full lockfile.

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
containers via `FLAVORITHM_SMOKE_URL` (skipping a redundant host build). If a
pre-push check fails, `EXIT` traps print container logs, clean up disposable
containers and volumes, and abort before `docker push` so GHCR never records a
broken `sha-<commit>` tag. Once verified, `publish` authenticates with
`--password-stdin`, logs out of `ghcr.io` on `EXIT`, retries transient
`docker login ghcr.io` and `docker push` errors up to three times with bounded
exponential backoff, and fails immediately on permanent `401`, `403`, or
`denied` errors. Job conditionals skip the gate runner on failed, fork,
pull-request, scheduled, and manual CI or Security `workflow_run` events, so
non-push CI and Security runs cannot trigger publication. To recover a missed
`main` release, `Publish container` can be dispatched manually on `main` with a
full 40-character `commit_sha`; the gate verifies that the commit is on `main`
(`identical` or `behind`), has passing CI and Security `push` runs on `main`,
and does not already exist in GHCR before exporting the verified SHA to
`publish`. Per-commit concurrency and commit tags avoid duplicate pushes or a
delayed run overwriting a newer release tag. The workflow uses the built-in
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
