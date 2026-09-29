#!/usr/bin/env bash
# Operate Charlie on this server. Run from this folder (infra/prod).
#
#   ./deploy.sh init                 first time: create .env with generated secrets
#   ./deploy.sh up [TAG]             deploy (default: the TAG in .env, normally "prod")
#   ./deploy.sh status               containers, health, current images
#   ./deploy.sh logs [SERVICE]       follow logs (api, web, caddy, postgres, backup…)
#   ./deploy.sh users ARGS…          manage accounts: list | add | role | deactivate | activate
#   ./deploy.sh pod-secrets CMD      stored pod passwords: rotate | check (see docs/runbooks)
#   ./deploy.sh identity-from-neon   copy users from Neon to this server's postgres, once
#   ./deploy.sh backup               take a backup now
#   ./deploy.sh backups              list backups
#   ./deploy.sh restore STAMP        restore the local database and files from a backup
#   ./deploy.sh rollback TAG         run an earlier build (e.g. sha-1a2b3c4, or local-1a2b3c4
#                                    when CHARLIE_BASE_PATH is set and images are built here)
#   ./deploy.sh down                 stop everything (data volumes are kept)
set -euo pipefail
cd "$(dirname "$0")"

env_get() { [[ -f .env ]] && grep -E "^$1=" .env | tail -1 | cut -d= -f2- || true; }

# Behind an existing reverse proxy (CHARLIE_BASE_PATH set, e.g. /charlie):
# no Caddy, images built here. See compose.behind-proxy.yaml.
BASE_PATH="$(env_get CHARLIE_BASE_PATH)"
COMPOSE=(docker compose -f compose.yaml)
if [[ -n "$BASE_PATH" ]]; then
  COMPOSE+=(-f compose.behind-proxy.yaml)
  # The build that is running, so status/restore/down address the same images.
  [[ -f .deployed-tag ]] && export CHARLIE_TAG="$(cat .deployed-tag)"
fi
[[ -f compose.override.yaml ]] && COMPOSE+=(-f compose.override.yaml)

say() { printf '\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

# The keyring that encrypts pod passwords (ADR 0007): v1:<base64 of 32 bytes>.
new_pod_key() { printf 'v1:%s' "$(openssl rand -base64 32)"; }
hex_secret() { openssl rand -hex 24; }

# Secrets added by later releases, generated on the first `up` that needs them.
# The second argument names the generator (default: a hex password).
add_generated() {
  local key="$1" generator="${2:-hex_secret}" value
  value="$(env_get "$key")"
  if [[ -z "$value" || "$value" == "__generated__" ]]; then
    sed -i "/^$key=/d" .env
    printf '%s=%s\n' "$key" "$("$generator")" >> .env
    say "generated $key in .env"
    if [[ "$key" == POD_SECRET_KEYS ]]; then
      say "copy POD_SECRET_KEYS to the password manager: backups hold only ciphertext"
    fi
  fi
  return 0
}

need_env() {
  [[ -f .env ]] || die "no .env here. Run ./deploy.sh init first."
  add_generated SANDBOX_PASSWORD
  add_generated POD_SECRET_KEYS new_pod_key
  local mode
  mode="$(stat -c %a .env 2>/dev/null || echo 600)"
  [[ "$mode" == "600" ]] || { chmod 600 .env; say "tightened .env to mode 600"; }
  local keys=(CHARLIE_DOMAIN POSTGRES_PASSWORD SESSION_SECRET)
  [[ -n "$BASE_PATH" ]] || keys+=(ACME_EMAIL) # Caddy's certificate
  for key in "${keys[@]}"; do
    local value
    value="$(env_get "$key")"
    [[ -n "$value" && "$value" != "__generated__" ]] || die "$key is empty in .env"
  done
  if [[ "$(env_get AUTH_MODE)" == "clerk" ]]; then
    for key in CLERK_PUBLISHABLE_KEY CLERK_SECRET_KEY; do
      [[ -n "$(env_get "$key")" ]] || die "$key is empty in .env (needed for AUTH_MODE=clerk)"
    done
  fi
  if [[ "$(env_get AUTH_MODE)" == "oidc" ]]; then
    for key in OIDC_ISSUER OIDC_CLIENT_ID OIDC_CLIENT_SECRET; do
      [[ -n "$(env_get "$key")" ]] || die "$key is empty in .env (needed for AUTH_MODE=oidc)"
    done
  fi
}

wait_healthy() {
  local domain url
  domain="$(env_get CHARLIE_DOMAIN)"
  url="https://$domain$BASE_PATH/api/health/ready"
  say "waiting for $url"
  for _ in $(seq 1 60); do
    if curl -fsS --max-time 5 ${CURL_INSECURE:+-k} "$url" >/dev/null 2>&1; then
      say "Charlie is up at https://$domain$BASE_PATH/"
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
  sed -i "s/^SANDBOX_PASSWORD=.*/SANDBOX_PASSWORD=$(openssl rand -hex 24)/" .env
  sed -i "/^POD_SECRET_KEYS=/d" .env && printf 'POD_SECRET_KEYS=%s\n' "$(new_pod_key)" >> .env
  mkdir -p backups
  say "created .env (mode 600) with generated secrets"
  echo "Now edit .env: CHARLIE_DOMAIN, ACME_EMAIL and the sign-in settings (AUTH_MODE, OIDC_* or CLERK_*)."
  echo "Users live in this server's postgres unless IDENTITY_DATABASE_URL names another."
  echo "Copy POD_SECRET_KEYS from .env to the password manager: without it, restored"
  echo "pod passwords cannot be decrypted (backups hold only ciphertext)."
  echo "Then: docker login ghcr.io   (a token with read:packages)"
  echo "      ./deploy.sh up"
  echo "      ./deploy.sh users add <username> <email> admin"
}

cmd_up() {
  need_env
  local tag="${1:-$(env_get CHARLIE_TAG)}"
  mkdir -p "$(env_get BACKUP_DIR || echo ./backups)"
  if [[ -n "$BASE_PATH" ]]; then
    # Build the API and the web app together from this checkout, tagged with
    # its commit, so the two always match.
    # A TAG argument (rollback) reuses images built earlier.
    if [[ -n "${1:-}" ]]; then
      export CHARLIE_TAG="$1"
      docker image inspect "charlie-local-api:$1" "charlie-local-web:$1" >/dev/null 2>&1 \
        || die "no local images tagged $1 (see: docker images 'charlie-local-*')"
    else
      export CHARLIE_TAG="local-$(git rev-parse --short HEAD)$(git diff --quiet HEAD -- ../.. || echo -dirty)"
      say "building api and web ($CHARLIE_TAG, served at $BASE_PATH/)"
      "${COMPOSE[@]}" build api web
    fi
    "${COMPOSE[@]}" pull --quiet postgres backup
  else
    export CHARLIE_TAG="${tag:-prod}"
    say "pulling images ($CHARLIE_TAG)"
    "${COMPOSE[@]}" pull --quiet
  fi
  ensure_identity_db
  say "starting (migrations run first)"
  "${COMPOSE[@]}" up -d --remove-orphans
  wait_healthy
  [[ -z "$BASE_PATH" ]] || echo "$CHARLIE_TAG" > .deployed-tag
  "${COMPOSE[@]}" images api web
  docker image prune -f >/dev/null # dangling layers only; tagged builds stay for rollback
}

# Identity on this server (IDENTITY_DATABASE_URL empty): make sure its
# database exists. A fresh volume gets it here too; an existing one (from
# before identity moved off Neon) gets it on the first `up` after.
local_identity() { [[ -z "$(env_get IDENTITY_DATABASE_URL)" ]]; }

create_identity_db() {
  "${COMPOSE[@]}" up -d --wait postgres >/dev/null
  if [[ -z "$("${COMPOSE[@]}" exec -T postgres psql -U charlie -d charlie -tAc     "SELECT 1 FROM pg_database WHERE datname = 'charlie_identity'")" ]]; then
    "${COMPOSE[@]}" exec -T postgres createdb -U charlie charlie_identity
    say "created the charlie_identity database (users, roles, preferences)"
  fi
}

ensure_identity_db() { if local_identity; then create_identity_db; fi; }

# One-time move of the identity data from Neon to this server's postgres.
# .env changes only after the copy succeeded.
cmd_identity_from_neon() {
  need_env
  local neon
  neon="$(env_get IDENTITY_DATABASE_URL)"
  [[ -n "$neon" ]] || die "IDENTITY_DATABASE_URL is already empty: identity is on this server"
  neon="$(printf '%s' "$neon" | sed 's#^postgresql+[a-z0-9]*://#postgresql://#')"
  create_identity_db
  say "stopping the app while users are copied"
  "${COMPOSE[@]}" stop api worker maintenance web
  say "copying from Neon"
  if ! "${COMPOSE[@]}" run --rm --no-deps -T --entrypoint sh -e NEON="$neon" backup -c     'pg_dump --format=custom --no-owner "$NEON" | pg_restore --clean --if-exists --no-owner -d charlie_identity'; then
    "${COMPOSE[@]}" up -d
    die "the copy failed; the app is back on Neon and nothing changed there"
  fi
  cp .env ".env.before-identity-move"
  chmod 600 ".env.before-identity-move"
  sed -i "s#^IDENTITY_DATABASE_URL=.*#IDENTITY_DATABASE_URL=#" .env
  say "starting the app on the local identity database"
  "${COMPOSE[@]}" up -d
  wait_healthy
  "${COMPOSE[@]}" exec -T api python -m charlie.users list
  echo "Done: users now live on this server (the old .env is in .env.before-identity-move)."
  echo "Keep Neon until you have checked the users above, then it can be deleted."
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
  "${COMPOSE[@]}" stop api worker maintenance web
  say "restoring the database"
  # Restore with the same tools that wrote the dump (the backup container).
  "${COMPOSE[@]}" exec -T backup pg_restore --clean --if-exists --no-owner \
    -d charlie < "$dir/charlie.dump"
  say "restoring files"
  "${COMPOSE[@]}" run --rm --no-deps -T --entrypoint sh \
    -v "$(cd "$dir" && pwd):/restore:ro" api -c \
    'find /data/files -mindepth 1 -delete && tar -C /data -xzf /restore/files.tar.gz'
  if local_identity && [[ -f "$dir/identity.dump" ]]; then
    say "restoring users (identity)"
    ensure_identity_db
    "${COMPOSE[@]}" exec -T backup pg_restore --clean --if-exists --no-owner \
      -d charlie_identity < "$dir/identity.dump"
  fi
  say "starting the app"
  "${COMPOSE[@]}" up -d
  wait_healthy
  if ! local_identity; then
    echo "Identity data (Neon) was not touched. Use Neon's point-in-time restore for that,"
    echo "or load $dir/identity.dump into a Neon branch."
  fi
}

case "${1:-}" in
  init) cmd_init ;;
  up) shift; cmd_up "${1:-}" ;;
  rollback) shift; [[ -n "${1:-}" ]] || die "usage: ./deploy.sh rollback sha-<commit>"; cmd_up "$1" ;;
  status) "${COMPOSE[@]}" ps; "${COMPOSE[@]}" images api web ;;
  logs) shift; "${COMPOSE[@]}" logs -f --tail=200 "$@" ;;
  users) shift; "${COMPOSE[@]}" exec -T api python -m charlie.users "$@" ;;
  identity-from-neon) cmd_identity_from_neon ;;
  pod-secrets) shift; "${COMPOSE[@]}" exec -T api python -m charlie.pod_secrets "$@" ;;
  backup)
    "${COMPOSE[@]}" exec -T backup sh /backup.sh now
    say "the backup holds pod passwords only encrypted; POD_SECRET_KEYS (in .env) is not in it"
    ;;
  backups) ls -1 "$(env_get BACKUP_DIR || echo ./backups)" | grep -E '^20' || echo "no backups yet" ;;
  restore) shift; need_env; cmd_restore "${1:-}" ;;
  down) "${COMPOSE[@]}" down ;;
  *) sed -n '2,18p' "$0"; exit 1 ;;
esac
