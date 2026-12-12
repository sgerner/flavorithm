#!/bin/sh
set -eu

cleanup_runtime_dir() {
	exit_status=$?
	trap - EXIT INT TERM HUP
	if [ "$exit_status" -ne 0 ] &&
		[ -n "${FLAVORITHM_UPDATER_AUTO_RUNTIME_DIR:-}" ] &&
		[ "${FLAVORITHM_UPDATER_RUNTIME_SCRIPT:-}" = "${FLAVORITHM_UPDATER_AUTO_RUNTIME_DIR}/update.sh" ] &&
		[ ! -L "$FLAVORITHM_UPDATER_AUTO_RUNTIME_DIR" ] &&
		[ -d "$FLAVORITHM_UPDATER_AUTO_RUNTIME_DIR" ]; then
		rm -rf "$FLAVORITHM_UPDATER_AUTO_RUNTIME_DIR"
	fi
	exit "$exit_status"
}
trap cleanup_runtime_dir EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

if [ -z "${FLAVORITHM_UPDATER_RUNTIME_SCRIPT:-}" ]; then
	umask_prev="$(umask)"
	umask 077
	runtime_dir="$(mktemp -d "${TMPDIR:-/tmp}/flavorithm-updater.XXXXXX")"
	FLAVORITHM_UPDATER_AUTO_RUNTIME_DIR="$runtime_dir"
	FLAVORITHM_UPDATER_RUNTIME_SCRIPT="$runtime_dir/update.sh"
	export FLAVORITHM_UPDATER_AUTO_RUNTIME_DIR FLAVORITHM_UPDATER_RUNTIME_SCRIPT
	umask "$umask_prev"
	chmod 0700 "$runtime_dir"
elif [ "${FLAVORITHM_UPDATER_RUNTIME_SCRIPT}" != "${FLAVORITHM_UPDATER_AUTO_RUNTIME_DIR:-}/update.sh" ]; then
	unset FLAVORITHM_UPDATER_AUTO_RUNTIME_DIR
fi
runtime_script="$FLAVORITHM_UPDATER_RUNTIME_SCRIPT"
if [ "$0" != "$runtime_script" ]; then
	runtime_dir="$(dirname "$runtime_script")"
	mkdir -p "$runtime_dir"
	if [ -L "$runtime_dir" ]; then
		printf '%s\n' "[flavorithm-updater] Refusing symlinked runtime directory: $runtime_dir" >&2
		exit 1
	fi
	chmod 0700 "$runtime_dir"
	umask_prev="$(umask)"
	umask 077
	tmp_runtime="$(mktemp "$runtime_dir/update.sh.XXXXXX")"
	umask "$umask_prev"
	cp "$0" "$tmp_runtime"
	chmod 0700 "$tmp_runtime"
	mv -f "$tmp_runtime" "$runtime_script"
	exec /bin/sh "$runtime_script" "$@"
fi

for required_cmd in git docker; do
	if ! command -v "$required_cmd" >/dev/null 2>&1; then
		printf '%s\n' "[flavorithm-updater] Missing required command: $required_cmd" >&2
		exit 1
	fi
done

interval="${FLAVORITHM_UPDATE_INTERVAL_SECONDS:-900}"
timeout_seconds="${FLAVORITHM_UPDATE_COMMAND_TIMEOUT_SECONDS:-1800}"
branch="${FLAVORITHM_UPDATE_BRANCH:-main}"
repo_url="${FLAVORITHM_UPDATE_REPO_URL:-https://github.com/sgerner/flavorithm.git}"
github_api_url="${FLAVORITHM_GITHUB_API_URL:-https://api.github.com}"
ci_workflow_path="${FLAVORITHM_CI_WORKFLOW_PATH:-.github/workflows/ci.yml}"
security_workflow_path="${FLAVORITHM_SECURITY_WORKFLOW_PATH:-.github/workflows/security.yml}"
app_dir="${FLAVORITHM_UPDATE_APP_DIR:-/app}"
source_script="${FLAVORITHM_UPDATER_SOURCE_SCRIPT:-$app_dir/deploy/skynet/update.sh}"
state_dir="${FLAVORITHM_UPDATE_STATE_DIR:-/state}"
deployed_state_file="$state_dir/deployed-state"
legacy_sha_file="$state_dir/deployed-sha"
legacy_image_file="$state_dir/deployed-image"
failed_sha_file="$state_dir/failed-sha"
rollback_pending_file="$state_dir/rollback-pending"
health_max_attempts="${FLAVORITHM_HEALTH_MAX_ATTEMPTS:-36}"
health_interval="${FLAVORITHM_HEALTH_INTERVAL_SECONDS:-5}"
max_polls="${FLAVORITHM_UPDATE_MAX_POLLS:-0}"

parse_nonneg_int() {
	case "$1" in
		'' | *[!0-9]*)
			printf '%s' "$2"
			;;
		*)
			parsed_int="$1"
			while :; do
				case "$parsed_int" in
					0[0-9]*) parsed_int="${parsed_int#0}" ;;
					*) break ;;
				esac
			done
			printf '%s' "$parsed_int"
			;;
	esac
}

build_max_retries="$(parse_nonneg_int "${FLAVORITHM_UPDATE_BUILD_MAX_RETRIES:-3}" 3)"
build_retry_base_delay="$(parse_nonneg_int "${FLAVORITHM_UPDATE_BUILD_RETRY_BASE_DELAY_SECONDS:-1}" 1)"
build_max_retry_delay="$(parse_nonneg_int "${FLAVORITHM_UPDATE_BUILD_MAX_RETRY_DELAY_SECONDS:-60}" 60)"
build_max_total_retry_delay="$(parse_nonneg_int "${FLAVORITHM_UPDATE_BUILD_MAX_TOTAL_RETRY_DELAY_SECONDS:-180}" 180)"

log() { printf '%s\n' "[flavorithm-updater] $*"; }

is_valid_sha() {
	[ "${#1}" -eq 40 ] && case "$1" in
		*[!0123456789abcdefABCDEF]*) return 1 ;;
		*) return 0 ;;
	esac
}

parse_github_repo() {
	repo_owner=""
	repo_name=""
	trimmed_url="${1%/}"
	case "$trimmed_url" in
		https://github.com/*)
			repo_path="${trimmed_url#https://github.com/}"
			;;
		ssh://git@github.com/*)
			repo_path="${trimmed_url#ssh://git@github.com/}"
			;;
		git@github.com:*)
			repo_path="${trimmed_url#git@github.com:}"
			;;
		*)
			return 1
			;;
	esac

	repo_path="${repo_path%.git}"
	case "$repo_path" in
		*/*/*) return 1 ;;
		*/*)
			repo_owner="${repo_path%%/*}"
			repo_name="${repo_path#*/}"
			;;
		*) return 1 ;;
	esac

	if [ -z "$repo_owner" ] || [ -z "$repo_name" ]; then
		return 1
	fi
	if [ "$repo_owner" = "." ] || [ "$repo_owner" = ".." ] || [ "$repo_name" = "." ] || [ "$repo_name" = ".." ]; then
		return 1
	fi
	case "$repo_owner" in
		-* | *[!A-Za-z0-9._-]*) return 1 ;;
	esac
	case "$repo_name" in
		-* | *[!A-Za-z0-9._-]*) return 1 ;;
	esac
	return 0
}

git_auth_b64=""
if [ -n "${FLAVORITHM_GITHUB_TOKEN:-}" ]; then
	git_auth_b64="$(printf 'x-access-token:%s' "$FLAVORITHM_GITHUB_TOKEN" | base64 | tr -d '\r\n')"
	if [ -z "${FLAVORITHM_GIT_AUTH_CONFIGURED:-}" ]; then
		case "$repo_url" in
			https://github.com/*)
				git_cfg_idx="${GIT_CONFIG_COUNT:-0}"
				case "$git_cfg_idx" in
					'' | *[!0-9]*) git_cfg_idx=0 ;;
				esac
				export "GIT_CONFIG_KEY_${git_cfg_idx}=http.https://github.com/.extraheader"
				export "GIT_CONFIG_VALUE_${git_cfg_idx}=AUTHORIZATION: basic ${git_auth_b64}"
				export "GIT_CONFIG_COUNT=$((git_cfg_idx + 1))"
				export FLAVORITHM_GIT_AUTH_CONFIGURED=1
				;;
		esac
	fi
fi

write_state_file() {
	mkdir -p "$state_dir"
	umask_prev="$(umask)"
	umask 077
	tmp_state="$(mktemp "$state_dir/.state.XXXXXX")"
	umask "$umask_prev"
	printf '%s\n' "$2" > "$tmp_state"
	chmod 0644 "$tmp_state"
	mv -f "$tmp_state" "$1"
}

read_state_file() {
	[ -f "$1" ] || return 0
	tr -d '[:space:]' < "$1" 2>/dev/null || true
}

write_deployed_state() {
	mkdir -p "$state_dir"
	umask_prev="$(umask)"
	umask 077
	tmp_state="$(mktemp "$state_dir/.state.XXXXXX")"
	umask "$umask_prev"
	printf '%s\n%s\n' "$1" "${2:-}" > "$tmp_state"
	chmod 0644 "$tmp_state"
	mv -f "$tmp_state" "$deployed_state_file"
	rm -f "$legacy_sha_file" "$legacy_image_file"
}

load_deployed_state() {
	deployed_sha=""
	deployed_image=""
	if [ -f "$deployed_state_file" ]; then
		line1=""
		line2=""
		{
			IFS= read -r line1 || true
			IFS= read -r line2 || true
		} < "$deployed_state_file"
		deployed_sha="$(printf '%s' "$line1" | tr -d '[:space:]')"
		deployed_image="$(printf '%s' "$line2" | tr -d '[:space:]')"
	else
		deployed_sha="$(read_state_file "$legacy_sha_file")"
		deployed_image="$(read_state_file "$legacy_image_file")"
	fi
}

run_compose() {
	timeout "$timeout_seconds" docker compose -p flavorithm \
		-f "$app_dir/compose.yml" \
		-f "$app_dir/deploy/skynet/compose.override.yml" \
		"$@"
}

inspect_container_health() {
	raw_state="$(docker inspect --format '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}' flavorithm 2>/dev/null || true)"
	[ -n "$raw_state" ] || return 0
	container_status="${raw_state%%|*}"
	health_status="${raw_state#*|}"
	if [ "$container_status" != running ]; then
		printf '%s\n' "$container_status"
	elif [ -n "$health_status" ]; then
		printf '%s\n' "$health_status"
	else
		printf '%s\n' "$container_status"
	fi
}

inspect_container_image() {
	docker inspect --format '{{.Image}}' flavorithm 2>/dev/null || true
}

is_terminal_failure_state() {
	case "$1" in
		unhealthy | exited | dead) return 0 ;;
		*) return 1 ;;
	esac
}

wait_until_healthy() {
	state=""
	attempts=0
	while [ "$attempts" -lt "$health_max_attempts" ]; do
		state="$(inspect_container_health)"
		if [ "$state" = healthy ]; then return 0; fi
		if is_terminal_failure_state "$state"; then
			break
		fi
		sleep "$health_interval"
		attempts=$((attempts + 1))
	done
	log "Flavorithm did not become healthy after the update (state=${state:-unknown})."
	return 1
}

is_sensitive_env_key() {
	case "$1" in
		FLAVORITHM_GITHUB_TOKEN | \
			FLAVORITHM_PROXY_SHARED_SECRET | \
			FLAVORITHM_OIDC_CLIENT_SECRET | \
			OPENAI_OAUTH_CLIENT_SECRET | \
			FLAVORITHM_OAUTH_ENCRYPTION_KEY | \
			RESEND_API_KEY | \
			BRAVE_SEARCH_API_KEY | \
			WHISPER_API_KEY)
			return 0
			;;
		*)
			return 1
			;;
	esac
}

trim_whitespace() {
	trimmed_value="$1"
	while :; do
		case "$trimmed_value" in
			' '* | '	'* | "$cr"* | '
'*)
				trimmed_value="${trimmed_value#?}"
				;;
			*)
				break
				;;
		esac
	done
	while :; do
		case "$trimmed_value" in
			*' ' | *'	' | *"$cr" | *'
')
				trimmed_value="${trimmed_value%?}"
				;;
			*)
				break
				;;
		esac
	done
}

add_secret_candidate() {
	raw_secret="$1"
	trim_whitespace "$raw_secret"
	if [ -z "$trimmed_value" ]; then
		return 0
	fi
	secret_candidates="${secret_candidates}${raw_secret}${secret_sep}"
	if [ "$trimmed_value" != "$raw_secret" ]; then
		secret_candidates="${secret_candidates}${trimmed_value}${secret_sep}"
	fi
}

collect_env_file_secrets() {
	env_file="$1"
	[ -f "$env_file" ] || return 0
	while IFS= read -r env_line || [ -n "$env_line" ]; do
		env_line="${env_line%"$cr"}"
		while :; do
			case "$env_line" in
				' '* | '	'*) env_line="${env_line#?}" ;;
				*) break ;;
			esac
		done
		case "$env_line" in
			'' | '#'*) continue ;;
			export' '* | export'	'*)
				env_line="${env_line#export}"
				while :; do
					case "$env_line" in
						' '* | '	'*) env_line="${env_line#?}" ;;
						*) break ;;
					esac
				done
				;;
		esac
		case "$env_line" in
			*=*) ;;
			*) continue ;;
		esac
		env_key="${env_line%%=*}"
		env_val="${env_line#*=}"
		while :; do
			case "$env_key" in
				*' ' | *'	') env_key="${env_key%?}" ;;
				*) break ;;
			esac
		done
		if ! is_sensitive_env_key "$env_key"; then
			continue
		fi
		trim_whitespace "$env_val"
		trimmed_env_val="$trimmed_value"
		if [ "${#trimmed_env_val}" -ge 2 ] &&
			[ "${trimmed_env_val#\"}" != "$trimmed_env_val" ] &&
			[ "${trimmed_env_val%\"}" != "$trimmed_env_val" ]; then
			parsed_val="${trimmed_env_val#\"}"
			parsed_val="${parsed_val%\"}"
		elif [ "${#trimmed_env_val}" -ge 2 ] &&
			[ "${trimmed_env_val#\'}" != "$trimmed_env_val" ] &&
			[ "${trimmed_env_val%\'}" != "$trimmed_env_val" ]; then
			parsed_val="${trimmed_env_val#\'}"
			parsed_val="${parsed_val%\'}"
		else
			parsed_val="$trimmed_env_val"
			case "$parsed_val" in
				*' #'* | *'	#'*) parsed_val="${parsed_val%%[ 	]#*}" ;;
			esac
			trim_whitespace "$parsed_val"
			parsed_val="$trimmed_value"
		fi
		add_secret_candidate "$parsed_val"
		if [ "$env_key" = "FLAVORITHM_GITHUB_TOKEN" ] && [ -n "$trimmed_value" ]; then
			env_token_b64="$(printf 'x-access-token:%s' "$parsed_val" | base64 | tr -d '\r\n')"
			add_secret_candidate "$env_token_b64"
		fi
	done < "$env_file"
}

redact_literal_in_logs() {
	secret="$1"
	[ -n "$redacted_logs" ] && [ -n "$secret" ] || return 0
	out=""
	rest="$redacted_logs"
	while :; do
		prefix="${rest%%"$secret"*}"
		if [ "$prefix" = "$rest" ]; then
			out="${out}${rest}"
			break
		fi
		out="${out}${prefix}[redacted]"
		rest="${rest#*"$secret"}"
	done
	redacted_logs="$out"
}

redact_and_print_stderr() {
	redacted_logs="$1"
	[ -n "$redacted_logs" ] || return 0

	cr="$(printf '\r')"
	secret_sep="$(printf '\037')"
	secret_candidates=""

	add_secret_candidate "${FLAVORITHM_GITHUB_TOKEN:-}"
	if [ -n "${FLAVORITHM_GITHUB_TOKEN:-}" ]; then
		clean_gh_token="$(printf '%s' "$FLAVORITHM_GITHUB_TOKEN" | tr -d '\r\n"\\')"
		add_secret_candidate "$clean_gh_token"
	fi
	add_secret_candidate "${git_auth_b64:-}"
	add_secret_candidate "${FLAVORITHM_PROXY_SHARED_SECRET:-}"
	add_secret_candidate "${FLAVORITHM_OIDC_CLIENT_SECRET:-}"
	add_secret_candidate "${OPENAI_OAUTH_CLIENT_SECRET:-}"
	add_secret_candidate "${FLAVORITHM_OAUTH_ENCRYPTION_KEY:-}"
	add_secret_candidate "${RESEND_API_KEY:-}"
	add_secret_candidate "${BRAVE_SEARCH_API_KEY:-}"
	add_secret_candidate "${WHISPER_API_KEY:-}"
	collect_env_file_secrets "$app_dir/.env"

	while [ -n "$secret_candidates" ]; do
		best_secret=""
		scan_list="$secret_candidates"
		while [ -n "$scan_list" ]; do
			candidate="${scan_list%%"$secret_sep"*}"
			scan_list="${scan_list#*"$secret_sep"}"
			if [ "${#candidate}" -gt "${#best_secret}" ]; then
				best_secret="$candidate"
			fi
		done
		if [ -z "$best_secret" ]; then
			break
		fi
		redact_literal_in_logs "$best_secret"
		next_candidates=""
		scan_list="$secret_candidates"
		while [ -n "$scan_list" ]; do
			candidate="${scan_list%%"$secret_sep"*}"
			scan_list="${scan_list#*"$secret_sep"}"
			if [ -n "$candidate" ] && [ "$candidate" != "$best_secret" ]; then
				next_candidates="${next_candidates}${candidate}${secret_sep}"
			fi
		done
		secret_candidates="$next_candidates"
	done

	if [ -n "$redacted_logs" ]; then
		printf '%s\n' "$redacted_logs" >&2
	fi
}

capture_redacted_container_logs() {
	container_logs="$(docker logs --tail 60 flavorithm 2>&1 || true)"
	redact_and_print_stderr "$container_logs"
}

is_permanent_build_error() {
	[ -n "$1" ] || return 1
	printf '%s\n' "$1" | tr '[:upper:]' '[:lower:]' | awk '
		{
			line = $0
			gsub(/(^|[^0-9a-z._-])[0-9]+(\.[0-9]+)?[ \t]*(ms|us|ns|msec|msecs|usec|usecs|nsec|nsecs|sec|secs|seconds?|kb|kib|mb|mib|gb|gib|bytes?|px|rem|lines?|cols?|columns?)([^a-z0-9_]|$)/, " ", line)
		}
		line ~ /(^|[^0-9a-z._:,(\/-])(http(\/[0-9]+(\.[0-9]+)?)?[ \t]+((status|code|error|response)([ \t]+code)?[ \t:=]*)?|((http|unexpected)[ \t]+)?(status([ \t]+code)?|status_code|http_status|response[ \t]+(status|code)|returned([ \t]+error)?|npm[ \t]+(err!|error))[ \t:=]+)(401|403|404)([^0-9a-z._:,(\/-]|$)/ ||
		line ~ /(^|[^0-9a-z._:,(\/-])((unexpected|http)[ \t]+status|(registry|gateway|upstream|proxy)[ \t]+).*:[ \t]+(401|403|404)([^0-9a-z._:,(\/-]|$)/ ||
		line ~ /(^|[^0-9a-z._:,-])(401[ \t]+unauthorized|403[ \t]+forbidden|404[ \t]+not[ \t]+found)([^a-z0-9_]|$)/ ||
		line ~ /(^|[^0-9a-z._:-])e(401|403|404)([^0-9a-z._:-]|$)/ ||
		/(^|[^a-z])(unauthorized|forbidden|pull access denied|access denied|authentication required|manifest unknown)([^a-z]|$)/ {
			found = 1
			exit 0
		}
		END { exit(found ? 0 : 1) }
	'
}

is_timeout_build_error() {
	[ "$1" -eq 124 ] || [ "$1" -eq 143 ]
}

is_transient_build_error() {
	transient_status="$1"
	transient_output="$2"
	if is_timeout_build_error "$transient_status"; then
		return 0
	fi
	[ -n "$transient_output" ] || return 1
	printf '%s\n' "$transient_output" | tr '[:upper:]' '[:lower:]' | awk '
		{
			line = $0
			gsub(/(^|[^0-9a-z._-])[0-9]+(\.[0-9]+)?[ \t]*(ms|us|ns|msec|msecs|usec|usecs|nsec|nsecs|sec|secs|seconds?|kb|kib|mb|mib|gb|gib|bytes?|px|rem|lines?|cols?|columns?)([^a-z0-9_]|$)/, " ", line)
		}
		line ~ /(^|[^0-9a-z._:,(\/-])(http(\/[0-9]+(\.[0-9]+)?)?[ \t]+((status|code|error|response)([ \t]+code)?[ \t:=]*)?|((http|unexpected)[ \t]+)?(status([ \t]+code)?|status_code|http_status|response[ \t]+(status|code)|returned([ \t]+error)?|npm[ \t]+(err!|error)|(registry|gateway|upstream|proxy)[ \t]+(error|returned|response|status)?)[ \t:=]+)(429|5[0-9][0-9])([^0-9a-z._:,(\/-]|$)/ ||
		line ~ /(^|[^0-9a-z._:,(\/-])((unexpected|http)[ \t]+status|(registry|gateway|upstream|proxy)[ \t]+).*:[ \t]+(429|5[0-9][0-9])([^0-9a-z._:,(\/-]|$)/ ||
		line ~ /(^|[^0-9a-z._:,-])(429[ \t]+too[ \t]+many[ \t]+requests|500[ \t]+internal[ \t]+server[ \t]+error|502[ \t]+bad[ \t]+gateway|503[ \t]+service[ \t]+unavailable|504[ \t]+gateway[ \t]+time-?out)([^a-z0-9_]|$)/ ||
		line ~ /(^|[^0-9a-z._:-])e(429|5[0-9][0-9])([^0-9a-z._:-]|$)/ ||
		/(toomanyrequests|too many requests|rate limit|ratelimit)/ ||
		/(^|[^a-z0-9_])(econnreset|econnrefused|etimedout|eai_again|enotfound|ehostunreach|enetunreach|epipe|esockettimedout|fetch_error)([^a-z0-9_]|$)/ ||
		/:[ \t]+eof([^a-z0-9_]|$)/ ||
		/(connection reset|connection refused|connection timed out|operation timed out|i\/o timeout|tls handshake timeout|context deadline exceeded|context canceled|request timeout|client\.timeout|timed out|temporary failure in name resolution|no such host|network is unreachable|reset by peer|broken pipe|socket hang up|unexpected eof|unexpected end of json input|fetch failed|service unavailable|bad gateway|gateway time-?out|internal server error|temporarily unavailable|server misbehaving|proxyconnect|http2:|tls:)/ {
			found = 1
			exit 0
		}
		END { exit(found ? 0 : 1) }
	'
}

build_with_retries() {
	build_remaining_sleep="$build_max_total_retry_delay"
	build_attempt=0
	while :; do
		build_status=0
		build_output="$(run_compose build --pull flavorithm 2>&1)" || build_status=$?

		if [ "$build_status" -eq 0 ]; then
			return 0
		fi

		redact_and_print_stderr "$build_output"

		if ! is_timeout_build_error "$build_status"; then
			if is_permanent_build_error "$build_output"; then
				log "Image build failed with a permanent error (exit $build_status); aborting without retry."
				return 1
			fi

			if ! is_transient_build_error "$build_status" "$build_output"; then
				log "Image build failed with a non-transient error (exit $build_status); aborting without retry."
				return 1
			fi
		fi

		if [ "$build_attempt" -ge "$build_max_retries" ]; then
			log "Image build failed transiently after $((build_attempt + 1)) attempts (exit $build_status)."
			return 2
		fi

		build_shift_exp="$build_attempt"
		if [ "$build_shift_exp" -gt 16 ]; then
			build_shift_exp=16
		fi
		build_mult=1
		build_mult_idx=0
		while [ "$build_mult_idx" -lt "$build_shift_exp" ]; do
			build_mult=$((build_mult * 2))
			build_mult_idx=$((build_mult_idx + 1))
		done
		build_raw_delay=$((build_retry_base_delay * build_mult))
		build_capped_delay="$build_raw_delay"
		if [ "$build_capped_delay" -gt "$build_max_retry_delay" ]; then
			build_capped_delay="$build_max_retry_delay"
		fi
		if [ "$build_capped_delay" -gt 0 ] && [ "$build_remaining_sleep" -le 0 ]; then
			log "Image build transient retry delay budget exhausted after $((build_attempt + 1)) attempts (exit $build_status)."
			return 2
		fi
		build_delay="$build_capped_delay"
		if [ "$build_delay" -gt "$build_remaining_sleep" ]; then
			build_delay="$build_remaining_sleep"
		fi
		build_remaining_sleep=$((build_remaining_sleep - build_delay))
		build_attempt=$((build_attempt + 1))
		log "Image build failed transiently (exit $build_status); retrying in ${build_delay}s (retry $build_attempt/$build_max_retries)."
		if [ "$build_delay" -gt 0 ]; then
			sleep "$build_delay"
		fi
	done
}

ensure_rollback_image() {
	if [ -n "$deployed_image" ]; then
		if [ ! -f "$deployed_state_file" ] && [ ! -f "$rollback_pending_file" ] && is_valid_sha "$deployed_sha"; then
			write_deployed_state "$deployed_sha" "$deployed_image"
		fi
		docker tag "$deployed_image" flavorithm:rollback 2>/dev/null || true
		return 0
	fi

	if [ -f "$rollback_pending_file" ] || ! is_valid_sha "$deployed_sha"; then
		return 0
	fi

	current_local_sha="$(git -C "$app_dir" -c safe.directory="$app_dir" rev-parse HEAD 2>/dev/null || true)"
	if [ "$current_local_sha" != "$deployed_sha" ]; then
		return 0
	fi

	if [ "$(inspect_container_health)" = healthy ]; then
		current_image="$(inspect_container_image)"
		if [ -n "$current_image" ]; then
			write_deployed_state "$deployed_sha" "$current_image"
			deployed_image="$current_image"
			docker tag "$deployed_image" flavorithm:rollback 2>/dev/null || true
		fi
	fi
}

github_api_get() {
	api_url="$1"
	api_timeout=60
	if [ "$timeout_seconds" -lt "$api_timeout" ] 2>/dev/null; then
		api_timeout="$timeout_seconds"
	fi

	if [ -n "${FLAVORITHM_GITHUB_TOKEN:-}" ]; then
		clean_token="$(printf '%s' "$FLAVORITHM_GITHUB_TOKEN" | tr -d '\r\n"\\')"
		printf 'header = "Authorization: Bearer %s"\n' "$clean_token" |
			curl --fail --silent --show-error --location \
				--connect-timeout 15 \
				--max-time "$api_timeout" \
				--config - \
				-H 'Accept: application/vnd.github+json' \
				-H 'X-GitHub-Api-Version: 2022-11-28' \
				-H 'User-Agent: flavorithm-updater' \
				"$api_url"
	else
		curl --fail --silent --show-error --location \
			--connect-timeout 15 \
			--max-time "$api_timeout" \
			-H 'Accept: application/vnd.github+json' \
			-H 'X-GitHub-Api-Version: 2022-11-28' \
			-H 'User-Agent: flavorithm-updater' \
			"$api_url"
	fi
}

verify_push_gates() {
	target_sha="$1"
	if [ -z "$branch" ]; then
		return 1
	fi
	encoded_branch="$(jq -rn --arg branch "$branch" '$branch | @uri' 2>/dev/null)" || return 1
	repo_full_name="${repo_owner}/${repo_name}"
	gate_state='{"fetched":0,"ci":null,"security":null}'
	runs_page=1

	while :; do
		if [ "$runs_page" -gt 50 ]; then
			return 1
		fi

		runs_url="${github_api_url%/}/repos/${repo_owner}/${repo_name}/actions/runs?head_sha=${target_sha}&event=push&branch=${encoded_branch}&per_page=100&page=${runs_page}"
		runs_response="$(github_api_get "$runs_url")" || return 1

		gate_out="$(
			printf '%s\n' "$runs_response" | jq -er \
				--arg sha "$target_sha" \
				--arg branch "$branch" \
				--arg repo "$repo_full_name" \
				--arg ci_wf "$ci_workflow_path" \
				--arg sec_wf "$security_workflow_path" \
				--argjson state "$gate_state" '
				def normalize_path:
					if type == "string" then
						(index("@") as $i | if $i == null then . else .[:$i] end) | sub("^/+"; "")
					else
						""
					end;
				def run_key:
					[.run_number, .run_attempt, .id];

				if (. | type) != "object" or (.workflow_runs | type) != "array" then
					error("invalid workflow_runs")
				elif (.total_count != null) and (((.total_count | type) != "number") or ((.total_count | isfinite) | not) or (.total_count < 0) or ((.total_count | floor) != .total_count)) then
					error("invalid total_count")
				else
					($ci_wf | normalize_path) as $ci_norm
					| ($sec_wf | normalize_path) as $sec_norm
					| if ($ci_norm == "" or $sec_norm == "") then
						error("invalid workflow path")
					else
						(.workflow_runs | length) as $page_len
						| ($state.fetched + $page_len) as $fetched
						| (.total_count // $fetched) as $total
						| if ($fetched < $total) and ($page_len == 0) then
							error("truncated workflow_runs")
						else
							[
								.workflow_runs[]
								| select((. | type) == "object")
								| select(
									((.head_sha | if type == "string" then ascii_downcase else "" end) == ($sha | ascii_downcase)) and
									(.event == "push") and
									(.head_branch == $branch) and
									((.head_repository | type) == "object") and
									(.head_repository.fork != true) and
									((.head_repository.full_name | if type == "string" then ascii_downcase else "" end) == ($repo | ascii_downcase))
								)
								| (.path | normalize_path) as $norm_path
								| select($norm_path == $ci_norm or $norm_path == $sec_norm)
								| if ((.run_number | type) != "number") or ((.run_number | isfinite) | not) then
									error("invalid run_number")
								else
									{
										path: $norm_path,
										run_number: .run_number,
										run_attempt: (if (.run_attempt | type) == "number" and (.run_attempt | isfinite) then .run_attempt else 1 end),
										id: (if (.id | type) == "number" and (.id | isfinite) then .id else 0 end),
										status: .status,
										conclusion: .conclusion
									}
								end
							] as $candidates
							| (
								reduce $candidates[] as $r (
									$state | .fetched = $fetched;
									(if $r.path == $ci_norm and (.ci == null or (($r | run_key) > (.ci | run_key))) then .ci = $r else . end)
									| (if $r.path == $sec_norm and (.security == null or (($r | run_key) > (.security | run_key))) then .security = $r else . end)
								)
							) as $next
							| (
								if $fetched < $total then
									"more"
								elif (
									$next.ci != null and
									$next.ci.status == "completed" and
									$next.ci.conclusion == "success" and
									$next.security != null and
									$next.security.status == "completed" and
									$next.security.conclusion == "success"
								) then
									"ready"
								else
									"not_ready"
								end
							) + ":" + ($next | tojson)
						end
					end
				end
			' 2>/dev/null
		)" || return 1

		gate_decision="${gate_out%%:*}"
		gate_state="${gate_out#*:}"
		case "$gate_decision" in
			more)
				runs_page=$((runs_page + 1))
				;;
			ready)
				return 0
				;;
			*)
				return 1
				;;
		esac
	done
}

rollback_to_deployed() {
	failed_candidate="$1"
	load_deployed_state
	if ! is_valid_sha "$deployed_sha"; then
		log "No rollback target: no valid deployed SHA recorded; clearing pending rollback marker."
		if is_valid_sha "$failed_candidate"; then
			write_state_file "$failed_sha_file" "$failed_candidate"
		fi
		rm -f "$rollback_pending_file"
		return 0
	fi

	log "Rolling back /app and container to $deployed_sha."
	if ! timeout "$timeout_seconds" git -C "$app_dir" -c safe.directory="$app_dir" reset --hard "$deployed_sha"; then
		log "Git reset to $deployed_sha failed during rollback."
		return 1
	fi

	if ! run_compose config --quiet; then
		log "Compose config validation failed after resetting /app to $deployed_sha."
		return 1
	fi

	if [ -n "$deployed_image" ]; then
		docker tag "$deployed_image" flavorithm:rollback 2>/dev/null || true
	fi
	if ! docker tag flavorithm:rollback flavorithm:local; then
		log "Failed to retag flavorithm:rollback to flavorithm:local."
		return 1
	fi

	capture_redacted_container_logs

	if ! run_compose up -d --no-deps flavorithm; then
		log "Failed to recreate flavorithm during rollback."
		return 1
	fi

	if ! wait_until_healthy; then
		log "Rollback container did not pass health check."
		return 1
	fi

	if is_valid_sha "$failed_candidate" && [ "$failed_candidate" != "$deployed_sha" ]; then
		write_state_file "$failed_sha_file" "$failed_candidate"
		log "Rollback to $deployed_sha succeeded; skipping broken commit $failed_candidate."
	else
		existing_failed="$(read_state_file "$failed_sha_file")"
		if [ "$existing_failed" = "$deployed_sha" ]; then
			rm -f "$failed_sha_file"
		fi
		log "Rollback to $deployed_sha succeeded."
	fi
	rm -f "$rollback_pending_file"
	return 0
}

recover_from_transient_build_failure() {
	transient_candidate="$1"
	load_deployed_state
	if ! is_valid_sha "$deployed_sha"; then
		log "Transient build failure for $transient_candidate with no valid deployed SHA; clearing pending rollback marker and retrying in ${interval}s."
		rm -f "$rollback_pending_file"
		return 0
	fi

	log "Transient build failure for $transient_candidate; resetting /app to $deployed_sha without blacklisting."
	if ! timeout "$timeout_seconds" git -C "$app_dir" -c safe.directory="$app_dir" reset --hard "$deployed_sha"; then
		log "Git reset to $deployed_sha failed after transient build error; falling back to rollback."
		if ! rollback_to_deployed ""; then
			log "Rollback failed after transient build recovery error; retrying recovery in ${interval}s."
		fi
		return 0
	fi

	if ! run_compose config --quiet; then
		log "Compose config validation failed after resetting /app to $deployed_sha; falling back to rollback."
		if ! rollback_to_deployed ""; then
			log "Rollback failed after transient build recovery error; retrying recovery in ${interval}s."
		fi
		return 0
	fi

	transient_container_state="$(inspect_container_health)"
	if [ "$transient_container_state" != healthy ]; then
		log "Flavorithm container is not healthy (state=${transient_container_state:-unknown}) after transient build failure; falling back to rollback."
		if ! rollback_to_deployed ""; then
			log "Rollback failed after transient build recovery error; retrying recovery in ${interval}s."
		fi
		return 0
	fi

	rm -f "$rollback_pending_file"
	log "Reset /app to $deployed_sha after transient build failure; keeping healthy container running and retrying $transient_candidate in ${interval}s."
	return 0
}

poll_once() {
	load_deployed_state
	if [ -f "$rollback_pending_file" ] && ! is_valid_sha "$deployed_sha"; then
		log "No rollback target: deployed SHA is missing or invalid; clearing pending rollback marker."
		rm -f "$rollback_pending_file"
	fi

	ensure_rollback_image

	if [ -f "$rollback_pending_file" ]; then
		pending_failed_sha="$(read_state_file "$rollback_pending_file")"
		log "Retrying pending rollback to $deployed_sha."
		if ! rollback_to_deployed "$pending_failed_sha"; then
			log "Recovery retry failed; retrying in ${interval}s."
		fi
		return 0
	fi

	failed_sha="$(read_state_file "$failed_sha_file")"

	if ! parse_github_repo "$repo_url"; then
		log "Invalid GitHub repository URL ($repo_url); retrying in ${interval}s."
		return 0
	fi

	remote_sha="$(timeout "$timeout_seconds" git ls-remote "$repo_url" "refs/heads/$branch" 2>/dev/null | awk 'NR == 1 { print $1 }')"
	if ! is_valid_sha "$remote_sha"; then
		log "Could not resolve a valid 40-character SHA for origin/$branch; retrying in ${interval}s."
		return 0
	fi

	if [ "$remote_sha" = "$deployed_sha" ]; then
		log "No update detected ($remote_sha)."
		return 0
	fi

	if [ -n "$failed_sha" ] && [ "$remote_sha" = "$failed_sha" ]; then
		log "Skipping previously failed commit $remote_sha."
		return 0
	fi

	if ! command -v curl >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1; then
		log "Skipping $remote_sha: curl and jq are required to verify GitHub Actions push gates."
		return 0
	fi

	if ! verify_push_gates "$remote_sha"; then
		log "Skipping $remote_sha: GitHub Actions CI and Security push gates have not completed with success."
		return 0
	fi

	log "Deploying verified commit $remote_sha (last successful deploy: ${deployed_sha:-none})."
	if ! timeout "$timeout_seconds" git -C "$app_dir" -c safe.directory="$app_dir" fetch --no-tags "$repo_url" "$remote_sha"; then
		log "Git fetch failed for $remote_sha; retrying in ${interval}s."
		return 0
	fi

	write_state_file "$rollback_pending_file" "recover"
	if ! timeout "$timeout_seconds" git -C "$app_dir" -c safe.directory="$app_dir" checkout --force "$remote_sha"; then
		log "Git checkout failed for $remote_sha; restoring ${deployed_sha:-none}."
		if ! rollback_to_deployed ""; then
			log "Rollback failed after checkout error; retrying recovery in ${interval}s."
		fi
		return 0
	fi

	build_sha="$(git -C "$app_dir" -c safe.directory="$app_dir" rev-parse HEAD 2>/dev/null || true)"
	if [ "$build_sha" != "$remote_sha" ]; then
		log "Checkout SHA mismatch (expected $remote_sha, got ${build_sha:-none}); rolling back."
		write_state_file "$rollback_pending_file" "$remote_sha"
		if ! rollback_to_deployed "$remote_sha"; then
			log "Rollback failed; retrying recovery in ${interval}s."
		fi
		return 0
	fi

	if ! run_compose config --quiet; then
		log "Compose validation, build, or health check failed for $remote_sha; rolling back."
		write_state_file "$rollback_pending_file" "$remote_sha"
		if ! rollback_to_deployed "$remote_sha"; then
			log "Rollback failed; retrying recovery in ${interval}s."
		fi
		return 0
	fi

	build_result=0
	build_with_retries || build_result=$?

	if [ "$build_result" -eq 2 ]; then
		recover_from_transient_build_failure "$remote_sha"
		return 0
	fi

	if [ "$build_result" -ne 0 ]; then
		log "Compose validation, build, or health check failed for $remote_sha; rolling back."
		write_state_file "$rollback_pending_file" "$remote_sha"
		if ! rollback_to_deployed "$remote_sha"; then
			log "Rollback failed; retrying recovery in ${interval}s."
		fi
		return 0
	fi

	if run_compose up -d --no-deps flavorithm && \
		wait_until_healthy; then
		healthy_image="$(inspect_container_image)"
		write_deployed_state "$build_sha" "$healthy_image"
		rm -f "$rollback_pending_file" "$failed_sha_file"
		if [ -n "$healthy_image" ]; then
			docker tag "$healthy_image" flavorithm:rollback 2>/dev/null || true
		fi
		log "Flavorithm updated successfully ($build_sha)."

		if [ -f "$source_script" ] && ! cmp -s "$source_script" "$runtime_script"; then
			runtime_dir="$(dirname "$runtime_script")"
			if [ -L "$runtime_dir" ]; then
				log "Refusing symlinked runtime directory: $runtime_dir"
				exit 1
			fi
			chmod 0700 "$runtime_dir"
			umask_prev="$(umask)"
			umask 077
			tmp_runtime="$(mktemp "$runtime_dir/update.sh.XXXXXX")"
			umask "$umask_prev"
			cp "$source_script" "$tmp_runtime"
			chmod 0700 "$tmp_runtime"
			mv -f "$tmp_runtime" "$runtime_script"
			log "Updater script changed; re-executing $runtime_script."
			exec /bin/sh "$runtime_script" "$@"
		fi
	else
		log "Compose validation, build, or health check failed for $remote_sha; rolling back."
		write_state_file "$rollback_pending_file" "$remote_sha"
		if ! rollback_to_deployed "$remote_sha"; then
			log "Rollback failed; retrying recovery in ${interval}s."
		fi
	fi
}

completed_polls=0
while :; do
	poll_once
	completed_polls=$((completed_polls + 1))
	if [ "$max_polls" -gt 0 ] && [ "$completed_polls" -ge "$max_polls" ]; then
		exit 0
	fi
	sleep "$interval"
done
