#!/usr/bin/env bash
# Checks the stack every few minutes and alerts when something goes wrong or
# comes right again (docs/slo.md). Run by charlie-monitor.timer; by hand:
#
#   ./monitor.sh            check now; alert only on a change
#   ./monitor.sh status     print every check, alert nothing
#
# Alerts go to ALERT_WEBHOOK_URL in .env (a Teams or Slack incoming webhook;
# both accept {"text": ...}) and always to the journal.
set -uo pipefail
cd "$(dirname "$0")"

env_get() { [[ -f .env ]] && grep -E "^$1=" .env | tail -1 | cut -d= -f2- || true; }
DOMAIN="$(env_get CHARLIE_DOMAIN)"
BASE="$(env_get CHARLIE_BASE_PATH)"
BACKUPS="$(env_get BACKUP_DIR)"; BACKUPS="${BACKUPS:-./backups}"
WEBHOOK="$(env_get ALERT_WEBHOOK_URL)"
STATE=.monitor-state
URL="https://$DOMAIN$BASE"

problems=()
MODE="${1:-}"
check() { # name, command...
  local name="$1" out result=ok
  shift
  if ! out="$("$@" 2>&1)"; then
    result=FAIL
    problems+=("$name: ${out:-failed}")
  fi
  if [[ "$MODE" == status ]]; then printf '%-5s %-7s %s\n' "$result" "$name" "$out"; fi
  return 0
}

http_ok() { # path
  local body code
  body="$(mktemp)"
  code="$(curl -s -o "$body" -w '%{http_code}' --max-time 10 ${CURL_INSECURE:+-k} "$URL$1")"
  if [[ "$code" != 200 ]]; then
    if [[ "$code" == 000 ]]; then
      echo "no answer from $URL$1"
    else
      echo "HTTP $code $(head -c 200 "$body" | tr '\n' ' ')"
    fi
    rm -f "$body"
    return 1
  fi
  rm -f "$body"
}

backup_fresh() {
  local newest age
  newest="$(ls -1d "$BACKUPS"/20* 2>/dev/null | tail -1)"
  [[ -n "$newest" ]] || { echo "no backups in $BACKUPS"; return 1; }
  age=$(( $(date +%s) - $(stat -c %Y "$newest") ))
  (( age < 26 * 3600 )) || { echo "newest backup $(basename "$newest") is $((age / 3600)) h old"; return 1; }
}

disk_ok() {
  local used
  for dir in / /var/lib/docker "$BACKUPS"; do
    [[ -e "$dir" ]] || continue
    used="$(df --output=pcent "$dir" | tail -1 | tr -dc 0-9)"
    (( used < 85 )) || { echo "$dir is ${used}% full"; return 1; }
  done
}

check "api" http_ok /api/health/ready
check "worker" http_ok /api/health/worker
check "backup" backup_fresh
check "disk" disk_ok

[[ "$MODE" == status ]] && exit $(( ${#problems[@]} > 0 ))

now="$(printf '%s\n' "${problems[@]}" | sort)"
before="$(cat "$STATE" 2>/dev/null || true)"
[[ "$now" == "$before" ]] && exit 0
printf '%s' "$now" > "$STATE"

if [[ -n "$now" ]]; then
  message="Mythics HDL Console ($DOMAIN$BASE) needs attention:"$'\n'"$now"
else
  message="Mythics HDL Console ($DOMAIN$BASE) is healthy again."
fi
echo "$message"
if [[ -n "$WEBHOOK" ]]; then
  payload="$(printf '%s' "$message" | python3 -c 'import json,sys; print(json.dumps({"text": sys.stdin.read()}))')"
  curl -s --max-time 10 -H 'Content-Type: application/json' -d "$payload" "$WEBHOOK" >/dev/null \
    || echo "monitor: could not reach ALERT_WEBHOOK_URL" >&2
fi
