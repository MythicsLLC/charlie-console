#!/usr/bin/env bash
# Follow the prod branch: whenever it moves, deploy that commit here.
# Run every minute by systemd (systemd/charlie-autodeploy.timer) from the
# server's own clone (/opt/charlie); never from a working copy.
#
#   ./auto-deploy.sh            deploy origin/prod if it has moved
#   ./auto-deploy.sh status     what is deployed, what prod is, last failure
#   ./auto-deploy.sh retry      forget the last failure and try again
#
# Only commits the promotion pipeline tested reach prod. A commit whose build
# or health check fails is not retried every minute (see `retry`), and the
# previous build is put back, so the site keeps running.
set -euo pipefail
cd "$(dirname "$0")"
REPO="$(git rev-parse --show-toplevel)"
BRANCH="${CHARLIE_DEPLOY_BRANCH:-prod}"
DEPLOYED=.deployed-commit
FAILED=.failed-commit

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"; }
short() { git rev-parse --short "$1"; }

case "${1:-}" in
  status)
    git -C "$REPO" fetch -q origin "$BRANCH" || true
    echo "deployed: $(cat "$DEPLOYED" 2>/dev/null || echo none) ($(cat .deployed-tag 2>/dev/null || echo -))"
    echo "$BRANCH:     $(git rev-parse "origin/$BRANCH")"
    echo "failed:   $(cat "$FAILED" 2>/dev/null || echo none)"
    exit 0 ;;
  retry) rm -f "$FAILED"; log "cleared the last failure" ;;
  "") ;;
  *) sed -n '2,13p' "$0"; exit 1 ;;
esac

# One deploy at a time (a build can outlast the timer's interval).
exec 9>/run/lock/charlie-autodeploy.lock
flock -n 9 || exit 0

git -C "$REPO" fetch -q origin "$BRANCH"
target="$(git rev-parse "origin/$BRANCH")"
[[ "$target" == "$(cat "$DEPLOYED" 2>/dev/null)" ]] && exit 0
[[ "$target" == "$(cat "$FAILED" 2>/dev/null)" ]] && exit 0

# This server serves Charlie under a path behind its own nginx; a commit from
# before that support would take the site down, so leave it alone.
if ! git -C "$REPO" cat-file -e "$target:infra/prod/compose.behind-proxy.yaml" 2>/dev/null; then
  log "skip $(short "$target"): no infra/prod/compose.behind-proxy.yaml in that commit"
  echo "$target" > "$FAILED"
  exit 0
fi

if [[ -n "$(git -C "$REPO" status --porcelain --untracked-files=no)" ]]; then
  log "refusing: $REPO has local changes; this clone must match $BRANCH exactly"
  exit 1
fi

previous_commit="$(git -C "$REPO" rev-parse HEAD)"
previous_tag="$(cat .deployed-tag 2>/dev/null || true)"
log "deploying $BRANCH $(short "$target") ($(git -C "$REPO" log -1 --format=%s "$target"))"
git -C "$REPO" checkout -q --detach "$target"

# deploy.sh itself may have changed in this commit: run the new one.
if ./deploy.sh up; then
  echo "$target" > "$DEPLOYED"
  rm -f "$FAILED"
  log "deployed $(short "$target") as $(cat .deployed-tag)"
  exit 0
fi

log "FAILED to deploy $(short "$target"); not retrying it until prod moves again (or: $0 retry)"
echo "$target" > "$FAILED"
git -C "$REPO" checkout -q --detach "$previous_commit"
if [[ -n "$previous_tag" ]]; then
  log "restoring the previous build $previous_tag"
  ./deploy.sh rollback "$previous_tag" || log "rollback failed too: check ./deploy.sh status"
fi
exit 1
