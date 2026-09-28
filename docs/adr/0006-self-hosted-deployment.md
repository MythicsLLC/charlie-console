# 0006. Self-hosted deployment on one Linux server

- **Status:** Accepted
- **Date:** 2026-09-27

## Context

Charlie runs on Mythics' own Linux server with Docker, reached by the public
through a domain name. It must be simple to operate, survive restarts and
failures, keep customer data on the server, and be recoverable.

## Decision

- **One Compose stack**, `infra/prod/compose.yaml`, operated only through
  `infra/prod/deploy.sh`: `init`, `up`, `rollback`, `users`, `backup`,
  `restore`, `status` and `logs`. Its services:

  | Service | Role |
  | --- | --- |
  | `caddy` | HTTPS with automatic Let's Encrypt certificates, HSTS; the only thing listening on the host (80/443) |
  | `web` | nginx, non-root: the SPA with a strict CSP, and the `/api` proxy |
  | `api` | FastAPI under uvicorn, `API_WORKERS` processes, non-root |
  | `migrate` | Runs both migration trees; the API starts only after it succeeds |
  | `maintenance` | Hourly housekeeping (expired sessions) |
  | `postgres` | Local data, on an **internal** network: no published port, no internet route |
  | `backup` | Nightly, described below |

- **Build once, promote the same image.** The promotion pipeline:
  - builds `charlie-api` and `charlie-web` once per commit and pushes them to
    GHCR as `sha-<commit>`;
  - tests those images in this very Compose file (HTTPS included);
  - then only re-tags them `prod`.

  The server never builds. It pulls `prod`, or a pinned `sha-…` for holds
  and rollbacks.
- **Secrets** live in `infra/prod/.env` (mode 600, never committed).
  `deploy.sh init` generates the database password and session secret, and
  `deploy.sh` refuses to start with required values missing. The API itself
  refuses production settings that are unsafe: dev login, default secrets,
  default database passwords, insecure cookies.
- **Backups.**
  - Every night: `pg_dump` of the local database, a tarball of uploaded
    files and a dump of the Neon identity database, with SHA-256 checksums.
    Each backup appears only once complete; 14 days are kept.
  - `deploy.sh restore` verifies the checksums before touching anything.
  - CI runs a full backup, damage and restore drill on every promotion.
- **Resilience.**
  - Every service has `restart: unless-stopped` and a healthcheck, and
    startup is ordered by health.
  - Logs rotate: 20 MB × 5 per service.
  - The API's readiness never depends on Neon (ADR 0005).
- **Files** (workbooks, `.dat`) sit on a Docker volume on the server's disk.
  Encryption at rest is the host's job: use a LUKS or cloud-encrypted volume
  for `/var/lib/docker` and the backup folder.

- **PostgreSQL 18** everywhere: the local database, CI, and the backup
  tools. This supersedes 0001's "PostgreSQL 16". Backups and restores must
  use the same major version as the servers they touch, and Neon runs 18.
  - The first backup/restore drill failed on a 16/17 mismatch.
  - The first connection to the real Neon project showed it runs 18. With
    17 tools, the nightly copy of the identity data would have failed.
  - PostgreSQL 18 images keep their data under `/var/lib/postgresql`, so
    the volume is mounted there, not at `.../data`.
- **Images apply OS security updates at build time** (`apk upgrade` /
  `apt-get upgrade`), and every promotion scans them. A HIGH or CRITICAL
  finding with a fix available blocks the release.

## Consequences

- A single server is a single point of failure. Recovery means provisioning
  a new server, running `deploy.sh init` and `up`, then `restore` from an
  off-site copy of the backups. The runbook documents this.
- Deploys are pull-based and manual (`./deploy.sh up`). Automatic
  deploy-on-promote can be added later (a webhook or SSH step), once the
  team is comfortable with the pipeline.
- The server needs outbound HTTPS to GHCR, Neon, the IdP, Let's Encrypt and,
  from Phase 4, the customers' Oracle pods.
