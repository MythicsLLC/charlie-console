# Running Charlie on the server

Everything here runs from this folder (`infra/prod`) through `./deploy.sh`.
The design is in [ADR 0005](../../docs/adr/0005-identity-in-neon-data-on-the-server.md)
(databases) and [ADR 0006](../../docs/adr/0006-self-hosted-deployment.md)
(deployment).

## What you need

- **A Linux server** with Docker Engine 24+ and the Compose plugin; 2 vCPU,
  4 GB RAM and 40 GB of disk to start.
  - Put `/var/lib/docker` and the backup folder on encrypted disks, because
    workbooks contain personal data.
- **A DNS name** (for example `charlie.mythics.com`) whose A/AAAA record
  points at the server.
- **Firewall:**
  - inbound: **80 and 443** only, plus SSH for you;
  - outbound: HTTPS to `ghcr.io`, your IdP and Let's Encrypt, and
    later to the customers' Oracle pods.
- **Nothing else for data:** users and customer data both live in the
  stack's own PostgreSQL ([ADR 0009](../../docs/adr/0009-all-data-on-the-server.md)).
  Moving from Neon: `./deploy.sh identity-from-neon` (once).
- **An OIDC app** in your IdP (Entra ID or Okta), with the redirect URI
  `https://<your domain>/api/auth/callback`.
- **A GitHub token** with `read:packages`, so the server can pull the private
  images.

## First install

```bash
git clone https://github.com/MythicsLLC/charlie-console.git /opt/charlie
cd /opt/charlie/infra/prod
./deploy.sh init            # creates .env (mode 600) with generated secrets
nano .env                   # CHARLIE_DOMAIN, ACME_EMAIL, IDENTITY_DATABASE_URL, OIDC_*
docker login ghcr.io        # user: your GitHub name; password: the read:packages token
./deploy.sh up              # pulls the prod images, migrates both databases, starts
./deploy.sh users add venkat venkataraman.tb@mythics.com admin "Venkataraman TB"
```

Open `https://<your domain>` and sign in with SSO. The first sign-in links
your IdP account to the user you added, matched by email.

## Filling the HDL library

A new install's catalog is empty: administrators keep it themselves, and no
migration arrives with somebody else's objects in it. Oracle's own object tree
is long enough that typing it in by hand is a day's work, so it is kept here
as SQL:

```bash
docker compose exec -T postgres \
  psql -v ON_ERROR_STOP=1 -U charlie -d charlie < hdl_catalog_seed.sql
```

It fills the catalog the HDL Library page reads - `catalog_modules`,
`catalog_business_objects` and `catalog_components` - with 7 modules, 31
business objects and 139 components (Core HR's Worker and its children, ORC's
JobRequisition and Candidate, Payroll, Benefits, Absence, Talent, Time and
Labor), each nested and marked mandatory as the hierarchy workbook has it.

It runs as one transaction, so a failure anywhere leaves the catalog as it
was. On a catalog that is already half filled in it adds what is missing and
then corrects the nesting and the mandatory flag of the components the
workbook names; a component somebody added themselves is left alone, nothing
is deleted, and attributes, rules and workspaces are untouched. Running it
twice is harmless - the second run finds nothing left to do. The three
queries it prints at the end are its own check: per-module counts, then two
result sets that should both be empty.

`hdl_catalog_seed.sql` is generated from the workbook by
`hdl_catalog_seed.py`, which is next to it. When the workbook changes, run
that again and commit what it writes rather than editing the SQL.

## Everyday operations

| Task | Command |
| --- | --- |
| Deploy the latest promoted build | `git pull && ./deploy.sh up` |
| What's running, and is it healthy | `./deploy.sh status` |
| Follow logs | `./deploy.sh logs api` (or `web`, `caddy`, `postgres`, `backup`, `migrate`) |
| People | `./deploy.sh users list` / `add` / `role <u> analyst` / `deactivate <u>` |
| Pod passwords: re-encrypt / verify | `./deploy.sh pod-secrets rotate` / `check` ([runbook](../../docs/runbooks/pod-credential-rotation.md)) |
| Backup now | `./deploy.sh backup` |
| List backups | `./deploy.sh backups` |
| Roll back to an earlier build | `./deploy.sh rollback sha-<commit>` (the commit ids are in GitHub → Actions → Promote) |
| Stop everything (data is kept) | `./deploy.sh down` |

`git pull` only updates this folder's scripts and Compose file. The
application itself comes from the images. A deploy runs the migrations
first; if they fail, the old containers keep serving.

## Behind an existing web server (ai.smarterp.com)

When the server already runs nginx on 80/443 and serves several tools,
Charlie runs under a path instead, with no Caddy. On ai.smarterp.com it is
`https://ai.smarterp.com/charlie/`.

- In `.env`: `CHARLIE_BASE_PATH=/charlie` and `CHARLIE_WEB_PORT=8090`.
  `deploy.sh` then adds [`compose.behind-proxy.yaml`](compose.behind-proxy.yaml).
  It builds the API and web images here, together from this checkout, instead
  of pulling them. Builds are tagged `local-<commit>`, so
  `./deploy.sh rollback local-<commit>` works.
- Host nginx: copy [`nginx-charlie.conf`](nginx-charlie.conf) to
  `/etc/nginx/snippets/charlie.conf` and `include` it in the site's
  `server { listen 443 ... }` block. Its `/__clerk/` route also needs
  `/etc/nginx/snippets/clerk-secret.conf` (mode 600):
  `proxy_set_header Clerk-Secret-Key "<CLERK_SECRET_KEY>";`

### Clerk sign-in

`AUTH_MODE=clerk` with `CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`.
The same publishable key feeds the web build and the API.

- **Environments:** production uses Clerk's production instance
  (`pk_live_`) and Neon's production branch. Development uses `pk_test_`
  and a Neon dev branch.
- **New people:** a first sign-in creates an *inactive* user in Neon. To let
  them in, activate them and set their role:
  `./deploy.sh users activate <u>` and `./deploy.sh users role <u> analyst`.
  People added beforehand by email (`./deploy.sh users add ...`) are linked
  on their first sign-in and go straight in.
- **No `clerk.<domain>` DNS?** Clerk can be reached through this site
  instead: set `CLERK_PROXY_URL=https://<domain>/__clerk` in `.env` and run
  `./clerk-proxy.sh on`. Undo with `./clerk-proxy.sh off` once Clerk's DNS
  records exist.

### Monitoring and alerts

[`monitor.sh`](monitor.sh) checks, every 5 minutes, that the API answers,
the push worker keeps up, last night's backup exists and the disks are
under 85%. It alerts when that changes (and again when it recovers), to
`ALERT_WEBHOOK_URL` (Teams or Slack) and the journal. Targets: [docs/slo.md](../../docs/slo.md).

```bash
cp /opt/charlie/infra/prod/systemd/charlie-monitor.* /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now charlie-monitor.timer
/opt/charlie/infra/prod/monitor.sh status   # every check, now
```

### Automatic deploys from `prod`

The server keeps its own clone at `/opt/charlie` on the `prod` branch.
A systemd timer runs [`auto-deploy.sh`](auto-deploy.sh) every minute.
When `prod` has moved, the script checks out that commit and runs
`./deploy.sh up`.

If the build or the health check fails:
- the previous build is put back;
- that commit is not retried until `prod` moves again.

Install once:

```bash
git clone https://github.com/MythicsLLC/charlie-console.git /opt/charlie
# copy .env (and backups/) into /opt/charlie/infra/prod, then:
cp /opt/charlie/infra/prod/systemd/charlie-autodeploy.* /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now charlie-autodeploy.timer
```

| Task | Command |
| --- | --- |
| What is deployed vs `prod` | `/opt/charlie/infra/prod/auto-deploy.sh status` |
| Follow deploys | `journalctl -u charlie-autodeploy -f` |
| Try a failed commit again | `/opt/charlie/infra/prod/auto-deploy.sh retry` |
| Pause automatic deploys | `systemctl stop charlie-autodeploy.timer` |

## Backups

- **What:** every night after `BACKUP_HOUR` (UTC), `backups/<stamp>/` receives:
  - `charlie.dump`: the local database (sessions and all customer data);
  - `files.tar.gz`: uploaded workbooks and generated `.dat` files;
  - `identity.dump`: the identity database (users, roles, preferences);
  - `SHA256SUMS`: checksums for the files above.
- **Not included:** `.env`, and so `POD_SECRET_KEYS`. Pod passwords are in
  the dump only encrypted: keep the keyring in the password manager, or
  restored pods need their passwords entered again.
- **Retention:** `BACKUP_KEEP_DAYS` (14) days.
- **Off-site copies:** backups on the same disk don't survive losing the
  server. Copy the folder off the server every night, for example with a
  host cron job:
  `rclone sync /opt/charlie/infra/prod/backups remote:charlie-backups`
- **Restore:** `./deploy.sh restore <stamp>`.
  - It checks the checksums, stops the app, restores the database and files,
    then starts the app again.
  - It asks you to type the stamp to confirm.
  - It restores the identity database too (users, roles, preferences).
    Only if `IDENTITY_DATABASE_URL` still points at Neon is identity left
    alone: then use Neon's point-in-time restore.
- **Drills:** every promotion to `prod` runs a backup, damage and restore
  drill in CI. Repeat one on the server each quarter.

## When things go wrong

| Symptom | Check |
| --- | --- |
| Site down, certificate errors | `./deploy.sh logs caddy`. DNS must point here and ports 80 and 443 must be open. Certificates live in the `caddy_data` volume; never delete it. |
| "Could not reach the API" | `./deploy.sh status`, then `./deploy.sh logs api` |
| Deploy stuck at "waiting" | `./deploy.sh logs migrate`: a failed migration stops the API from starting |
| Nobody can sign in, but signed-in users are fine | Neon is unreachable: `curl https://<domain>/api/health/identity`. Signed-in users keep working from the cache. Check the Neon status page and `IDENTITY_DATABASE_URL`. |
| "Your account has not been given access" | Add them: `./deploy.sh users add …` with the email their IdP reports |
| Disk filling up | `docker system df`; logs are capped at 100 MB per service; check `backups/` retention |

### Rolling back across a migration

Migrations stay backwards-compatible for one release, and `migrate` leaves a
database that is newer than the build alone, so `./deploy.sh rollback` to the
previous build just works.

**One exception:** builds from before 2026-09-29 (`8f358f5` and earlier) do
not know that rule. Rolling back from Phase 4.1 (`6b3c414` or later) to one
of them first needs the schema taken back, **while the newer build is still
running** — this deletes every stored pod password:

```sh
docker compose -f compose.yaml -f compose.behind-proxy.yaml exec -T api alembic -n app downgrade a0005
./deploy.sh rollback <tag>
```

(Drop `-f compose.behind-proxy.yaml` when Caddy serves the site.)

## Changing secrets

- **`SESSION_SECRET`:** edit `.env`, then `./deploy.sh up`. Only people
  midway through signing in are affected.
- **`POSTGRES_PASSWORD`:** change it inside PostgreSQL first, then edit
  `.env` and run `./deploy.sh up`:
  `docker compose exec postgres psql -U charlie -c "ALTER USER charlie PASSWORD '<new hex>'"`
- **`POD_SECRET_KEYS`:** never just replace it — the stored pod passwords
  would no longer open. Follow
  [the rotation runbook](../../docs/runbooks/pod-credential-rotation.md).
- **Neon password:** rotate it in the Neon console, update
  `IDENTITY_DATABASE_URL`, then run `./deploy.sh up`.
