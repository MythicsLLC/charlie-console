#!/usr/bin/env bash
# Route Clerk's Frontend API through this site (https://<domain>/__clerk) instead
# of clerk.<domain> DNS, or back. Uses CLERK_SECRET_KEY and CLERK_PROXY_URL
# from .env; the host nginx route is in nginx-charlie.conf.
#
#   ./clerk-proxy.sh status     show what Clerk has
#   ./clerk-proxy.sh on         set Clerk's proxy URL to CLERK_PROXY_URL
#   ./clerk-proxy.sh off        clear it (back to clerk.<domain>, needs its DNS)
set -euo pipefail
cd "$(dirname "$0")"

env_get() { grep -E "^$1=" .env | tail -1 | cut -d= -f2-; }
KEY="$(env_get CLERK_SECRET_KEY)"
[[ -n "$KEY" ]] || { echo "CLERK_SECRET_KEY is empty in .env" >&2; exit 1; }
API=https://api.clerk.com/v1

domains() { curl -fsS -H "Authorization: Bearer $KEY" "$API/domains"; }
show() {
  python3 -c 'import sys,json
for d in json.load(sys.stdin)["data"]: print(d["name"], "->", d.get("proxy_url") or "(no proxy: " + d["frontend_api_url"] + ")")'
}

case "${1:-status}" in
  status) domains | show ;;
  on | off)
    if [[ "$1" == on ]]; then
      URL="$(env_get CLERK_PROXY_URL)"
      [[ -n "$URL" ]] || { echo "CLERK_PROXY_URL is empty in .env" >&2; exit 1; }
      BODY="{\"proxy_url\":\"$URL\"}"
    else
      BODY='{"proxy_url":null}'
    fi
    ID="$(domains | python3 -c 'import sys,json; print(json.load(sys.stdin)["data"][0]["id"])')"
    curl -sS -X PATCH "$API/domains/$ID" -H "Authorization: Bearer $KEY" \
      -H "Content-Type: application/json" -d "$BODY" |
      python3 -c 'import sys,json
d=json.load(sys.stdin)
if "errors" in d: sys.exit("Clerk refused: " + "; ".join(e.get("long_message") or e["message"] for e in d["errors"]))
print("done:", d["name"], "->", d.get("proxy_url") or "(no proxy)")'
    ;;
  *) sed -n '2,8p' "$0"; exit 1 ;;
esac
