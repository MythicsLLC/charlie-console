#!/bin/sh
# Runs inside the `backup` container (postgres:18-alpine).
#
#   sh /backup.sh          loop: one backup a day, after BACKUP_HOUR (UTC)
#   sh /backup.sh now      one backup now, then exit
#
# Each backup is a folder /backups/<UTC stamp>/ holding:
#   charlie.dump        pg_dump (custom format) of the server's database
#   files.tar.gz        uploaded workbooks and generated .dat files
#   identity.dump       pg_dump of the identity database (local; or Neon, best effort)
#   SHA256SUMS          checksums, checked again before any restore
# A folder only gets its final name once complete, so a crash never leaves a
# half-written backup that looks valid. Folders older than BACKUP_KEEP_DAYS
# are deleted.
set -eu

KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
HOUR="${BACKUP_HOUR:-2}"

backup() {
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  work="/backups/.partial-$stamp"
  mkdir -p "$work"

  pg_dump --format=custom --no-owner --file="$work/charlie.dump"
  tar -C /data -czf "$work/files.tar.gz" files

  if [ -z "${IDENTITY_DATABASE_URL:-}" ]; then
    # Identity on this server (the default): the charlie_identity database.
    pg_dump --format=custom --no-owner --file="$work/identity.dump" --dbname=charlie_identity
  else
    # SQLAlchemy URLs name the driver (postgresql+psycopg://); libpq doesn't.
    identity_url="$(printf '%s' "$IDENTITY_DATABASE_URL" | sed 's#^postgresql+[a-z0-9]*://#postgresql://#')"
    if ! pg_dump --format=custom --no-owner --file="$work/identity.dump" "$identity_url"; then
      echo "backup: WARNING identity (Neon) dump failed; local data is still backed up" >&2
      rm -f "$work/identity.dump"
    fi
  fi

  (cd "$work" && sha256sum ./* > SHA256SUMS)
  mv "$work" "/backups/$stamp"
  echo "backup: $stamp complete ($(du -sh "/backups/$stamp" | cut -f1))"

  find /backups -mindepth 1 -maxdepth 1 -type d -name '20*' -mtime +"$KEEP_DAYS" \
    -print -exec rm -rf {} +
  rm -rf /backups/.partial-* 2>/dev/null || true
}

if [ "${1:-}" = "now" ]; then
  backup
  exit 0
fi

echo "backup: daily after $(printf '%02d' "$HOUR"):00 UTC, keeping $KEEP_DAYS days"
while :; do
  today="$(date -u +%Y%m%d)"
  if [ "$(date -u +%H)" -ge "$(printf '%02d' "$HOUR")" ] && ! ls -d "/backups/${today}T"* >/dev/null 2>&1; then
    backup || echo "backup: FAILED at $(date -u)" >&2
  fi
  sleep 300
done
