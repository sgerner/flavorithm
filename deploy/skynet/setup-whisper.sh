#!/bin/sh
set -eu

stack_dir="${FLAVORITHM_STACK_DIR:-/home/skynet/opt/stacks/flavorithm}"
model_dir="${FLAVORITHM_WHISPER_MODEL_DIR:-/home/skynet/opt/appdata/flavorithm-whisper}"
FLAVORITHM_WHISPER_MODEL_COMMIT="${FLAVORITHM_WHISPER_MODEL_COMMIT:-5359861c739e955e79d9a303bcbc70fb988958b1}"
FLAVORITHM_WHISPER_MODEL_SHA256="${FLAVORITHM_WHISPER_MODEL_SHA256:-60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe}"
model_url="${FLAVORITHM_WHISPER_MODEL_URL:-https://huggingface.co/ggerganov/whisper.cpp/resolve/$FLAVORITHM_WHISPER_MODEL_COMMIT/ggml-base.bin?download=true}"
curl_connect_timeout="${FLAVORITHM_CURL_CONNECT_TIMEOUT_SECONDS:-15}"
curl_max_time="${FLAVORITHM_CURL_MAX_TIME_SECONDS:-600}"
curl_retries="${FLAVORITHM_CURL_RETRIES:-5}"
curl_retry_delay="${FLAVORITHM_CURL_RETRY_DELAY_SECONDS:-5}"
health_max_attempts="${FLAVORITHM_HEALTH_MAX_ATTEMPTS:-72}"
health_interval="${FLAVORITHM_HEALTH_INTERVAL_SECONDS:-5}"
model_file="$model_dir/ggml-base.bin"
model_tmp="$model_file.part"

verify_model_sha256() {
  printf '%s  %s\n' "$FLAVORITHM_WHISPER_MODEL_SHA256" "$1" | sha256sum -c - >/dev/null 2>&1
}

inspect_container_health() {
  raw_state="$(docker inspect --format '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$1" 2>/dev/null || true)"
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

is_terminal_failure_state() {
  case "$1" in
    unhealthy | exited | dead) return 0 ;;
    *) return 1 ;;
  esac
}

trap 'rm -f "$model_tmp"; exit 1' INT TERM HUP

mkdir -p "$model_dir"
if ! command -v sha256sum >/dev/null 2>&1; then
  rm -f "$model_tmp"
  printf '%s\n' 'sha256sum is required to verify the Whisper model.' >&2
  exit 1
fi

if [ -f "$model_file" ] && verify_model_sha256 "$model_file"; then
  rm -f "$model_tmp"
else
  rm -f "$model_file" "$model_tmp"
  if ! curl --fail --location \
    --connect-timeout "$curl_connect_timeout" \
    --max-time "$curl_max_time" \
    --retry "$curl_retries" \
    --retry-delay "$curl_retry_delay" \
    --retry-all-errors \
    --output "$model_tmp" \
    "$model_url"; then
    rm -f "$model_tmp"
    printf '%s\n' 'Failed to download the Whisper model.' >&2
    exit 1
  fi
  if ! [ -s "$model_tmp" ] || ! verify_model_sha256 "$model_tmp"; then
    rm -f "$model_tmp"
    printf '%s\n' 'Whisper model checksum verification failed.' >&2
    exit 1
  fi
  mv "$model_tmp" "$model_file"
fi
# The service runs as UID 10001 and only needs read access to this model.
chmod 0755 "$model_dir"
chmod 0644 "$model_file"

cd "$stack_dir"
docker compose -p flavorithm -f compose.yml -f deploy/skynet/compose.override.yml config --quiet
docker compose -p flavorithm -f compose.yml -f deploy/skynet/compose.override.yml pull flavorithm-whisper
docker compose -p flavorithm -f compose.yml -f deploy/skynet/compose.override.yml up -d --no-deps flavorithm-whisper flavorithm

whisper_state=""
app_state=""
attempt=0
while [ "$attempt" -lt "$health_max_attempts" ]; do
  whisper_state="$(inspect_container_health flavorithm-whisper)"
  app_state="$(inspect_container_health flavorithm)"
  if [ "$whisper_state" = healthy ] && [ "$app_state" = healthy ]; then
    printf '%s\n' 'Local Whisper is healthy and connected to Flavorithm.'
    exit 0
  fi
  if is_terminal_failure_state "$whisper_state" || is_terminal_failure_state "$app_state"; then
    break
  fi
  sleep "$health_interval"
  attempt=$((attempt + 1))
done
docker logs --tail 60 flavorithm-whisper >&2 || true
docker logs --tail 60 flavorithm >&2 || true
printf '%s\n' "Local Whisper or Flavorithm did not become healthy (flavorithm-whisper=${whisper_state:-unknown}, flavorithm=${app_state:-unknown})." >&2
exit 1
