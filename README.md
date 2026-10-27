# Charlie Console

Mythics' console for preparing, validating and loading Oracle HCM data through
HCM Data Loader (HDL).

| Folder | What's in it |
| --- | --- |
| [`apps/api`](apps/api) | FastAPI app: auth, RBAC, database models and migrations |
| [`apps/web`](apps/web) | React + TypeScript app (Vite) |
| [`packages/ui`](packages/ui) | Design tokens and components cloned from the mockup's light theme |
| [`infra`](infra) | Dockerfiles, nginx, the local Compose stack, and [`infra/prod`](infra/prod): the server deployment |
| [`e2e`](e2e) | Playwright end-to-end suite (the gate for promoting to `prod`) |
| [`docs/PRODUCTION_PLAN.md`](docs/PRODUCTION_PLAN.md) | The plan for the production app. Part B is the exact UI spec. |
| [`docs/adr`](docs/adr) | Architecture decision records |
| [`mockup/`](mockup/) | The clickable mockup: the frozen reference for behaviour and styling |
| [`docs/mockup`](docs/mockup) | The mockup written down: each page's and dialog's elements, classes and labels, to read instead of running it |

## Status

- **Phase 0 (Foundations):** done. Sign in, the shell in light and dark, CI,
  and the `dev` → `prod` promotion pipeline.
- **Phase 1 (Core data):** done. Overview, Workspaces (wizard, clone,
  structure editor), Pods, Users, HDL Library and Rule library, all in React
  on the real API. Actions that need a later phase are shown disabled, with
  the reason as a tooltip.
- **Phase 2 (Journey):** done. Open a workspace: the HDL structure tree,
  the business-object screen, and each component's nine-step journey.
  Customer Data workbooks are uploaded and matched to components by sheet;
  attributes (with per-workspace overrides), source keys and the transform
  are real, and the Review step shows the .dat built from the customer's
  rows. Progress is saved on the server and shared by everyone in the
  workspace. Golden templates set component attributes in the HDL Library.
- **Phase 3 (Rules and validation):** done. Approved rules run against the
  staged rows in a sandbox; Validate, run history and the AI SQL assistant.
- **Phase 4 (Oracle integration):** done, and on. Pod credentials and the
  handshake, BI Publisher reports and reference data, the business object's
  DAT file, Upload to Cloud with live status in place on the business
  object's screen, and Logs. `HDL_PUSH_ENABLED` is on wherever the console
  runs, without a `.env` saying so, so a workspace pushes to the pod it
  points at; `HDL_PUSH_ENABLED=false` is what turns it off. A pod marked
  Production needs `HDL_PUSH_TO_PRODUCTION` as well, which follows nothing
  and stays off until the go-live
  ([runbook](docs/runbooks/first-push-to-a-pod.md)). A finished
  load brings back Oracle's own messages - readable in the console record by
  record, and kept as its error report - keeps the source workbook, the .dat
  and that report, and takes the customer's records out of the database
  ([design](docs/superpowers/specs/2026-10-20-wipe-and-load-archive-design.md)).
- **Phase 5 (Audit and customer):** done. Audit with its exports, the
  activity trail, and the customer dashboard.
- **Phase 6 (Hardening):** monitoring, alerts, runbooks, the load test and
  the accessibility pass are in. The pen test and the go-live sign-off
  ([plan §11](docs/PRODUCTION_PLAN.md#11-go-live-checklist)) are still open.
- **The clone (Part B):** every page follows the mockup's light theme. A test
  (`apps/web/src/app/mockupParity.test.ts`) compares the ported CSS with the
  mockup's, rule by rule, and lists the deliberate differences.

See the [roadmap](docs/PRODUCTION_PLAN.md#10-roadmap).

## Develop

Needs Node 22+, pnpm 10, [uv](https://docs.astral.sh/uv/) and Docker (for
PostgreSQL).

```bash
pnpm install
(cd apps/api && uv sync)

# PostgreSQL, with both databases: charlie (this server's data) and
# charlie_identity (users, roles, preferences)
docker compose -f infra/compose.yaml up -d postgres

# API on :8000: migrate both databases, load the demo accounts, run with reload
cd apps/api
cp ../../.env.example .env
uv run python -m charlie.migrate
uv run python -m charlie.seed
uv run uvicorn charlie.main:app --reload --port 8000

# Web on :5173 (proxies /api to :8000). In another terminal:
pnpm dev
```

Open http://localhost:5173 and sign in as `admin` (Administrator), `user`
(Analyst) or `acme.customer` (Customer). Dev login only exists when `ENV` is
`local` or `test`; everywhere else it's SSO (`AUTH_MODE=oidc`).

The whole stack in containers, served on http://localhost:8080:

```bash
docker compose -f infra/compose.yaml up --build
```

### Checks (what CI runs)

```bash
pnpm lint && pnpm format:check && pnpm typecheck && pnpm test && pnpm build
cd apps/api && uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest
```

The API tests use SQLite by default. Set `TEST_DATABASE_URL` to run them
against PostgreSQL, as CI does.

## Where data lives

Everything stays on the server ([ADR 0009](docs/adr/0009-all-data-on-the-server.md)):

- **The server's own PostgreSQL** holds two databases: `charlie` (sessions and
  all customer data, `DATABASE_URL`) and `charlie_identity` (users, roles, SSO
  links and preferences, `IDENTITY_DATABASE_URL`).
- **Uploaded files** stay on the server's disk.

## Deploying to the server

See **[infra/prod/README.md](infra/prod/README.md)**. In short:
`./deploy.sh init`, fill in `.env`, then `./deploy.sh up`. HTTPS, migrations,
nightly backups and restores are handled for you.

## Branches and releases

| Branch | What it holds |
| --- | --- |
| `dev` | Integration. Feature branches merge here by pull request. |
| `prod` | Only commits that passed the full test suite. **Never push to it by hand.** |

Every push to `dev` runs [**Promote dev to prod**](.github/workflows/promote.yml):

1. All the CI checks.
2. The production images are built once and pushed to GHCR as `sha-<commit>`.
3. Those images run in the **production** Compose stack, started by
   `deploy.sh` exactly as on the server (HTTPS included). On that stack:
   - the Playwright suite runs;
   - a backup, damage and restore drill runs.

If everything passes, the same images are tagged `prod` and the `prod`
branch is fast-forwarded to that commit. The server then runs
`./deploy.sh up`. See
[ADR 0004](docs/adr/0004-branches-and-promotion.md).

Run the end-to-end suite locally against a running stack:

```bash
pnpm --filter @charlie/e2e exec playwright install chromium   # once
E2E_BASE_URL=http://localhost:5173 pnpm --filter @charlie/e2e e2e
```

## Run the mockup

Needs Python 3 only.

```bash
python mockup/run.py --open      # http://127.0.0.1:8420
python mockup/run.py --reset     # reseed the demo data
```
