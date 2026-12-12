# Docker deployment

Flavorithm runs in a Node 24 container with a read-only application filesystem,
a non-root runtime user, and SQLite stored on persistent storage. The standard
Compose file binds port 3000 to loopback. The Skynet override attaches the app
to the host's existing `proxy` network and stores its database under
`/home/skynet/opt/appdata/flavorithm`.

## Run with Docker Compose

```sh
cp .env.example .env
```

Set `ORIGIN` to the public HTTPS origin and choose the sign-in mode before
starting the app. For a private local deployment, keep `FLAVORITHM_AUTH_MODE`
as `local`. Then build and start the service:

```sh
docker compose up -d --build
docker compose logs -f flavorithm
```

The container health check requests `GET /api/auth` through the app server.
Recipe and account data live in the Compose-managed `flavorithm-data` volume.
The Skynet override replaces that named volume with the bind mount
`/home/skynet/opt/appdata/flavorithm`; the backup and restore steps below work
with either storage setup.

## Back up and restore

Run these commands from the repository checkout. For Skynet, add
`-p flavorithm -f compose.yml -f deploy/skynet/compose.override.yml` to each
`docker compose` command so it selects the app's bind mount and deployment
project.

The online backup command uses Node 24's SQLite backup API against the running
database, so committed changes in the WAL are included. It writes a temporary
backup into `/app/data`, copies it out of the container, and removes the
temporary file. Always copy `oauth.key` separately when present (Codex
device-code connections, host-wide ChatGPT sharing, and local OAuth encrypt
tokens with `oauth.key` when that file exists), and also preserve any
configured `FLAVORITHM_OAUTH_ENCRYPTION_KEY` from `.env` (required for
registered hosted OAuth and used as the fallback when `oauth.key` is absent).

```sh
mkdir -p backups
container_id="$(docker compose ps -q flavorithm)"
test -n "$container_id"

docker compose exec -T flavorithm rm -f /app/data/flavorithm-backup.sqlite
docker compose exec -T flavorithm node --input-type=module -e '
import { DatabaseSync, backup } from "node:sqlite";
const db = new DatabaseSync("/app/data/flavorithm.sqlite", { readOnly: true });
await backup(db, "/app/data/flavorithm-backup.sqlite");
db.close();
'
docker cp "$container_id:/app/data/flavorithm-backup.sqlite" backups/flavorithm.sqlite
docker compose exec -T flavorithm rm -f /app/data/flavorithm-backup.sqlite
chmod 600 backups/flavorithm.sqlite

if docker compose exec -T flavorithm test -f /app/data/oauth.key; then
  docker cp "$container_id:/app/data/oauth.key" backups/oauth.key
  chmod 600 backups/oauth.key
else
  rm -f backups/oauth.key
fi
```

Backups contain private kitchen data and may contain OAuth credentials. Keep
the files and any hosted encryption key access restricted. Test restores before
relying on the backups.

To restore, stop the updater (on Skynet) and app gracefully first, then ensure
the `flavorithm:local` image and stopped `flavorithm` container exist before
copying files in. On a fresh Skynet host, create `/home/skynet/opt/appdata/flavorithm`
with `chown 1000:1000` first as shown below. The helper uses the container's
mounts and writes as the image's runtime user (UID 1000), so the named volume
and Skynet bind mount retain the expected ownership, and removes stale WAL and
shared-memory sidecars after replacing the database.

```sh
if docker compose config --services | grep -qx flavorithm-updater; then
  docker compose stop flavorithm-updater
fi
docker compose stop --timeout 30 flavorithm
docker compose up --no-start --build flavorithm
container_id="$(docker compose ps -aq flavorithm)"
test -n "$container_id"

docker run --rm --volumes-from "$container_id" --user 1000:1000 --entrypoint sh flavorithm:local -c '
  cat > /app/data/flavorithm.sqlite
  chmod 600 /app/data/flavorithm.sqlite
  rm -f /app/data/flavorithm.sqlite-wal /app/data/flavorithm.sqlite-shm
' < backups/flavorithm.sqlite

# Restore oauth.key whenever present (including Codex device-code and host-AI setups),
# or remove any stale target oauth.key when the backup omits it.
if [ -f backups/oauth.key ]; then
  docker run --rm --volumes-from "$container_id" --user 1000:1000 --entrypoint sh flavorithm:local -c '
    cat > /app/data/oauth.key
    chmod 600 /app/data/oauth.key
  ' < backups/oauth.key
else
  docker run --rm --volumes-from "$container_id" --user 1000:1000 --entrypoint sh flavorithm:local -c '
    rm -f /app/data/oauth.key
  '
fi

docker compose up -d flavorithm
# On Skynet, rebuild and restart flavorithm-updater only after flavorithm starts with the restored database and key:
# docker compose -p flavorithm -f compose.yml -f deploy/skynet/compose.override.yml up -d --build flavorithm-updater
```

If the deployment configures `FLAVORITHM_OAUTH_ENCRYPTION_KEY` (for registered
hosted OAuth or Codex fallback when `oauth.key` is absent), restore that
matching value in `.env` before starting `flavorithm`. Preserve `oauth.key`
whenever the backup includes it so existing Codex and host-AI credentials still
decrypt, and remove `/app/data/oauth.key` when the backup omits it so a stale
file key does not shadow `FLAVORITHM_OAUTH_ENCRYPTION_KEY`. Do not copy a
database by itself while the app is running: SQLite may have committed data in
its WAL that is not in the main database file.

## Deploy on Skynet with Authentik

The host uses Caddy, Authentik's embedded proxy outpost, and the
`favonia/cloudflare-ddns` updater. These files integrate Flavorithm into those
existing services:

- [`deploy/skynet/authentik-blueprint.yml`](../deploy/skynet/authentik-blueprint.yml)
  creates a single-app forward-auth provider, an Authentik application, and
  assigns the app to the embedded outpost while retaining the host's current
  proxy providers.
- [`deploy/skynet/Caddyfile.snippet`](../deploy/skynet/Caddyfile.snippet)
  forwards sign-in checks to Authentik, copies the authenticated identity, and
  injects the proxy assertion only after Authentik accepts the request.
- [`deploy/skynet/compose.override.yml`](../deploy/skynet/compose.override.yml)
  removes the public host port, uses the persistent app-data bind mount,
  connects `flavorithm` to the private `flavorithm-whisper` CPU transcription
  service on the internal `voice` network, and defines the hardened
  `flavorithm-updater` GitHub source updater built from
  [`deploy/skynet/Dockerfile.updater`](../deploy/skynet/Dockerfile.updater).
- [`deploy/skynet/setup-whisper.sh`](../deploy/skynet/setup-whisper.sh)
  downloads `ggml-base.bin` into `/home/skynet/opt/appdata/flavorithm-whisper`,
  pulls and starts `flavorithm-whisper` alongside `flavorithm`, and waits until
  both containers report `healthy`.

Generate a random shared secret with `openssl rand -hex 32` and store the same
value in the app's `.env` and the Caddy-only environment file. Keep both files
mode `0600`; do not commit them. Configure these values in the app's `.env`:

```dotenv
ORIGIN=https://eat.stevengerner.com
FLAVORITHM_AUTH_MODE=proxy
FLAVORITHM_PROXY_SHARED_SECRET=<same-random-value-in-both-files>
FLAVORITHM_PROXY_LOGOUT_URL=https://eat.stevengerner.com/outpost.goauthentik.io/sign_out
```

The app uses `x-authentik-uid`, `x-authentik-email`, and `x-authentik-name`
from the authenticated forward-auth response. The shared secret prevents a
direct request to the app container from forging those identity headers. The
app has no host-published port and is reachable only on Docker's `proxy`
network.

Add `eat.stevengerner.com` to the existing Cloudflare DDNS `DOMAINS` list, then
start the updater so it creates or updates the DNS record. Copy the Authentik
blueprint into `/home/skynet/opt/appdata/authentik/blueprints/`, append the
Caddy snippet to the host's Caddyfile, and load the Caddy-only secret into the
Caddy container through a dedicated env file. Validate and reload Caddy before
opening the public URL. Authentik's forward-auth application redirects
signed-out visitors directly to the existing Authentik login.

On the host, clone the public repository into
`/home/skynet/opt/stacks/flavorithm`, create its ignored `.env` file, and make
the persistent data directory writable by the image's `node` user (UID 1000):

```sh
mkdir -p /home/skynet/opt/appdata/flavorithm
chown 1000:1000 /home/skynet/opt/appdata/flavorithm
```

After configuration is ready, build the app, provision local Whisper with
`deploy/skynet/setup-whisper.sh`, initialize the updater state, and launch the
GitHub updater from the repository root:

```sh
docker compose -p flavorithm -f compose.yml -f deploy/skynet/compose.override.yml build --pull flavorithm
./deploy/skynet/setup-whisper.sh
mkdir -p /home/skynet/opt/appdata/flavorithm-updater
printf '%s\n%s\n' "$(git rev-parse HEAD)" "$(docker inspect --format '{{.Image}}' flavorithm)" \
  > /home/skynet/opt/appdata/flavorithm-updater/deployed-state
docker tag flavorithm:local flavorithm:rollback
docker compose -p flavorithm -f compose.yml -f deploy/skynet/compose.override.yml up -d --build flavorithm-updater
```

`setup-whisper.sh` downloads `ggml-base.bin` once under
`/home/skynet/opt/appdata/flavorithm-whisper`, starts `flavorithm-whisper` and
`flavorithm`, and waits until both `flavorithm-whisper` and `flavorithm` report
`healthy`. If you start `flavorithm` without `flavorithm-whisper`, `/api/voice`
detects that Whisper is unreachable and keeps `Automatic` voice input on browser
dictation until `setup-whisper.sh` completes.

Built from `deploy/skynet/Dockerfile.updater` with `git`, `curl`, `jq`, and
`setpriv` baked into a read-only container image, the updater starts via
`deploy/skynet/updater-entrypoint.sh`, repairs any legacy root-owned entries
under `/state` and `/app`, and clears capabilities (`CHOWN`, `DAC_READ_SEARCH`,
`SETGID`, `SETPCAP`, and `SETUID`) via `setpriv`
(`--inh-caps=-all --ambient-caps=-all --bounding-set=-all`) on both non-root
(dropping to the bind-mount owner UID/GID and `/var/run/docker.sock` group) and
root-owned fallback paths (storing Docker CLI config under `/tmp/.docker` on a
mode-`1777` `/tmp` tmpfs). `update.sh` then copies itself
into an isolated `0700` temporary directory (`mktemp -d`) at startup and checks
the public `main` branch every 15 minutes without requiring GitHub credentials.
Private deployments (or deployments needing authenticated GitHub API rate limits
or custom `FLAVORITHM_UPDATE_*` settings) can optionally create a dedicated
`.env.updater` file in the repository root (mode `0600`; do not commit it) and
set `FLAVORITHM_GITHUB_TOKEN` there using a fine-grained token scoped to the
repository with read-only **Actions** permission (plus read-only **Contents**
for private HTTPS clones). Keep updater variables out of `.env` so the web
container and host scripts never load repository credentials. When a new commit
differs from the deployed SHA in
`deployed-state` and `failed-sha`, it queries GitHub's Actions workflow-runs API
and deploys only after the latest `push` runs on `main` for both `CI`
(`.github/workflows/ci.yml`) and `Security` (`.github/workflows/security.yml`)
complete with `success` on the non-fork repository. It then fetches and checks
out the verified commit, validates Compose syntax with
`docker compose config --quiet`, rebuilds `flavorithm:local` (retrying
transient registry, network, rate-limit, and timeout errors with bounded
exponential backoff configured via `FLAVORITHM_UPDATE_BUILD_MAX_RETRIES`,
`FLAVORITHM_UPDATE_BUILD_RETRY_BASE_DELAY_SECONDS`,
`FLAVORITHM_UPDATE_BUILD_MAX_RETRY_DELAY_SECONDS`, and
`FLAVORITHM_UPDATE_BUILD_MAX_TOTAL_RETRY_DELAY_SECONDS`, while redacting
configured secrets from failed build output on `stderr`), and atomically
writes mode-`0644` state files—recording both the deployed SHA and image ID to
`deployed-state` (clearing `rollback-pending` and tagging `flavorithm:rollback`
non-fatally)—only after a `running` `flavorithm` container passes its `healthy` check (stopping polling
immediately on `unhealthy`, `exited`, or `dead` terminal states), re-executing its isolated runtime copy if `deploy/skynet/update.sh`
changed. Because the updater runs as the host checkout owner and writes `0644`
state files (`deployed-state`, `failed-sha`, and `rollback-pending`), the
non-root Skynet operator can inspect state files and run Git commands directly
in `/home/skynet/opt/stacks/flavorithm`. If transient image build retries are
exhausted, it resets `/app` to the deployed SHA, verifies Compose config and that
`flavorithm` remains `healthy`, clears `rollback-pending` without recreating the
healthy container or recording `failed-sha`, and retries on the next poll
(falling back to rollback without recording `failed-sha` if the reset, Compose
check, or health check fails, or clearing `rollback-pending` without resetting
`/app` when no valid deployed SHA exists yet). If Compose validation, a
deterministic or permanent image build error (`401`/`403`/`404`), or the health
check fails, it resets `/app` to the deployed SHA before retagging
`flavorithm:rollback` to `flavorithm:local`,
captures up to 60 redacted container log lines from `flavorithm` to `stderr`,
recreates `flavorithm`, verifies recovery health, and records `failed-sha` to skip the broken commit (retrying
recovery on subsequent polls if rollback fails, or clearing `rollback-pending`
when no valid deployed SHA exists yet). The updater needs the Docker socket to
build and replace the app container, so keep its compose file and host checkout
writable only by trusted administrators.

## Acceptance checks

1. Confirm `https://eat.stevengerner.com` resolves and Caddy has a valid TLS
   certificate.
2. Open the site while signed out of Authentik. It should go directly to
   Authentik, with no Flavorithm login choice.
3. Sign in with a new Authentik user and confirm the account and starter
   recipes are created. Sign out, then confirm the next visit returns to
   Authentik.
4. From the host, request the app container directly without the proxy secret
   and confirm the response is unauthorized. Check Caddy's forward-auth route
   and the Authentik outpost logs if sign-in fails.
5. Stop the container, back up the SQLite file, restart it, and confirm the
   signed-in kitchen remains available.
