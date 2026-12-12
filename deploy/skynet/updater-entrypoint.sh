#!/bin/sh
set -eu

if [ "$#" -eq 0 ]; then
	set -- /bin/sh /app/deploy/skynet/update.sh
fi

if [ "$(id -u)" -ne 0 ]; then
	exec "$@"
fi

app_dir="${FLAVORITHM_UPDATE_APP_DIR:-/app}"
state_dir="${FLAVORITHM_UPDATE_STATE_DIR:-/state}"

target_uid=""
target_gid=""
for dir in "$app_dir" "$state_dir"; do
	if [ -d "$dir" ]; then
		owner="$(stat -c '%u:%g' "$dir" 2>/dev/null || true)"
		uid="${owner%%:*}"
		gid="${owner#*:}"
		if [ -n "$uid" ] && [ -n "$gid" ] && [ "$uid" != "0" ]; then
			target_uid="$uid"
			target_gid="$gid"
			break
		fi
	fi
done

if [ -z "$target_uid" ]; then
	exec setpriv \
		--inh-caps=-all \
		--ambient-caps=-all \
		--bounding-set=-all \
		-- "$@"
fi

for dir in "$state_dir" "$app_dir"; do
	if [ -d "$dir" ]; then
		find "$dir" -xdev -depth -user 0 -exec chown -h "${target_uid}:${target_gid}" {} +
	fi
done

sock_gid=""
if [ -S /var/run/docker.sock ]; then
	sock_gid="$(stat -c '%g' /var/run/docker.sock 2>/dev/null || true)"
fi

if [ -n "$sock_gid" ] && [ "$sock_gid" != "$target_gid" ]; then
	exec setpriv \
		--reuid="$target_uid" \
		--regid="$target_gid" \
		--groups="$sock_gid" \
		--inh-caps=-all \
		--ambient-caps=-all \
		--bounding-set=-all \
		-- "$@"
fi

exec setpriv \
	--reuid="$target_uid" \
	--regid="$target_gid" \
	--clear-groups \
	--inh-caps=-all \
	--ambient-caps=-all \
	--bounding-set=-all \
	-- "$@"
