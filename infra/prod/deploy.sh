#!/usr/bin/env bash
# Operate Charlie on this server. Run from this folder (infra/prod).
#
#   ./deploy.sh init                 first time: create .env with generated secrets
#   ./deploy.sh up [TAG]             deploy (default: the TAG in .env, normally "prod")
#   ./deploy.sh status               containers, health, current images
#   ./deploy.sh logs [SERVICE]       follow logs (api, web, caddy, postgres, backup…)
#   ./deploy.sh users ARGS…          manage accounts: list | add | role | deactivate | activate
#   ./deploy.sh backup               take a backup now
#   ./deploy.sh backups              list backups
#   ./deploy.sh restore STAMP        restore the local database and files from a backup
#   ./deploy.sh rollback TAG         run an earlier build (e.g. sha-1a2b3c4)
#   ./deploy.sh down                 stop everything (data volumes are kept)
set -euo pipefail
cd "$(dirname "$0")"

COMPOSE=(docker compose -f compose.yaml)
[[ -f compose.override.yaml ]] && COMPOSE+=(-f compose.override.yaml)

say() { printf '\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

env_get() { grep -E "^$1=" .env | tail -1 | cut -d= -f2-; }

need_env() {
  [[ -f .env ]] || die "no .env here. Run ./deploy.sh init first."
  local mode
  mode="$(stat -c %a .env 2>/dev/null || echo 600)"
  [[ "$mode" == "600" ]] || { chmod 600 .env; say "tightened .env to mode 600"; }
  for key in CHARLIE_DOMAIN ACME_EMAIL POSTGRES_PASSWORD SESSION_SECRET IDENTITY_DATABASE_URL; do
    local value
    value="$(env_get "$key")"
    [[ -n "$value" && "$value" != "__generated__" ]] || die "$key is empty in .env"
  done
  if [[ "$(env_get AUTH_MODE)" == "oidc" ]]; then
    for key in OIDC_ISSUER OIDC_CLIENT_ID OIDC_CLIENT_SECRET; do
      [[ -n "$(env_get "$key")" ]] || die "$key is empty in .env (needed for AUTH_MODE=oidc)"
    done
  fi
}

wait_healthy() {
  local domain url
  domain="$(env_get CHARLIE_DOMAIN)"
  url="https://$domain/api/health/ready"
  say "waiting for $url"
  for _ in $(seq 1 60); do
    if curl -fsS --max-time 5 ${CURL_INSECURE:+-k} "$url" >/dev/null 2>&1; then
      say "Charlie is up at https://$domain"
      return 0
    fi
    sleep 3
  done
  "${COMPOSE[@]}" ps
  die "not healthy after 3 minutes. Check: ./deploy.sh logs api"
}

cmd_init() {
  [[ -f .env ]] && die ".env already exists; edit it instead"
  cp .env.example .env
  chmod 600 .env
  # Hex keeps the password URL-safe inside DATABASE_URL.
  sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" .env
  sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" .env
  mkdir -p backups
  say "created .env (mode 600) with generated secrets"
  echo "Now edit .env: CHARLIE_DOMAIN, ACME_EMAIL, IDENTITY_DATABASE_URL (Neon) and OIDC_*."
  echo "Then: docker login ghcr.io   (a token with read:packages)"
  echo "      ./deploy.sh up"
  echo "      ./deploy.sh users add <username> <email> admin"
}

cmd_up() {
  need_env
  local tag="${1:-$(env_get CHARLIE_TAG)}"
  export CHARLIE_TAG="${tag:-prod}"
  mkdir -p "$(env_get BACKUP_DIR || echo ./backups)"
  say "pulling images ($CHARLIE_TAG)"
  "${COMPOSE[@]}" pull --quiet
  say "starting (migrations run first)"
  "${COMPOSE[@]}" up -d --remove-orphans
  wait_healthy
  "${COMPOSE[@]}" images api web
  docker image prune -f >/dev/null
}

cmd_restore() {
  local stamp="${1:-}" dir
  [[ -n "$stamp" ]] || die "usage: ./deploy.sh restore <STAMP>   (see ./deploy.sh backups)"
  dir="$(env_get BACKUP_DIR || echo ./backups)/$stamp"
  [[ -d "$dir" ]] || die "no backup at $dir"
  (cd "$dir" && sha256sum -c --quiet SHA256SUMS) || die "checksums do not match; refusing to restore"

  if [[ "${FORCE:-}" != "1" ]]; then
    read -r -p "This replaces ALL local data with backup $stamp. Type the stamp to continue: " answer
    [[ "$answer" == "$stamp" ]] || die "cancelled"
  fi

  say "stopping the app"
  "${COMPOSE[@]}" stop api maintenance web
  say "restoring the database"
  # The backup container's pg_restore: the same version (17) that wrote the
  # dump. The postgres container's own tools are 16 and can't read it.
  "${COMPOSE[@]}" exec -T backup pg_restore --clean --if-exists --no-owner \
    -d charlie < "$dir/charlie.dump"
  say "restoring files"
  "${COMPOSE[@]}" run --rm --no-deps -T --entrypoint sh \
    -v "$(cd "$dir" && pwd):/restore:ro" api -c \
    'find /data/files -mindepth 1 -delete && tar -C /data -xzf /restore/files.tar.gz'
  say "starting the app"
  "${COMPOSE[@]}" up -d
  wait_healthy
  echo "Identity data (Neon) was not touched. Use Neon's point-in-time restore for that,"
  echo "or load $dir/identity.dump into a Neon branch."
}

case "${1:-}" in
  init) cmd_init ;;
  up) shift; cmd_up "${1:-}" ;;
  rollback) shift; [[ -n "${1:-}" ]] || die "usage: ./deploy.sh rollback sha-<commit>"; cmd_up "$1" ;;
  status) "${COMPOSE[@]}" ps; "${COMPOSE[@]}" images api web ;;
  logs) shift; "${COMPOSE[@]}" logs -f --tail=200 "$@" ;;
  users) shift; "${COMPOSE[@]}" exec -T api python -m charlie.users "$@" ;;
  backup) "${COMPOSE[@]}" exec -T backup sh /backup.sh now ;;
  backups) ls -1 "$(env_get BACKUP_DIR || echo ./backups)" | grep -E '^20' || echo "no backups yet" ;;
  restore) shift; need_env; cmd_restore "${1:-}" ;;
  down) "${COMPOSE[@]}" down ;;
  *) sed -n '2,15p' "$0"; exit 1 ;;
esac
