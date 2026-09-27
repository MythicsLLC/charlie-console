# Charlie Console

Mythics' console for preparing, validating and loading Oracle HCM data through
HCM Data Loader (HDL).

| Folder | What's in it |
| --- | --- |
| [`apps/api`](apps/api) | FastAPI app: auth, RBAC, database models and migrations |
| [`apps/web`](apps/web) | React + TypeScript app (Vite) |
| [`packages/ui`](packages/ui) | Design tokens and components cloned from the mockup's light theme |
| [`infra`](infra) | Dockerfiles, nginx and the local Compose stack |
| [`docs/PRODUCTION_PLAN.md`](docs/PRODUCTION_PLAN.md) | The plan for the production app. Part B is the exact UI spec. |
| [`docs/adr`](docs/adr) | Architecture decision records |
| [`mockup/`](mockup/) | The clickable mockup: the frozen reference for behaviour and styling |

## Status

**Phase 0 (Foundations)** is in place: sign in, the empty shell with role-based
navigation in light and dark, CI. Every page is a placeholder that names the
roadmap phase that builds it. See the
[roadmap](docs/PRODUCTION_PLAN.md#10-roadmap).

## Develop

Needs Node 22+, pnpm 10, [uv](https://docs.astral.sh/uv/) and Docker (for
PostgreSQL).

```bash
pnpm install
(cd apps/api && uv sync)

# PostgreSQL (plus Redis and MinIO for later phases)
docker compose -f infra/compose.yaml up -d postgres redis minio

# API on :8000: migrate, load the demo accounts, run with reload
cd apps/api
cp ../../.env.example .env
uv run alembic upgrade head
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

## Run the mockup

Needs Python 3 only.

```bash
python mockup/run.py --open      # http://127.0.0.1:8420
python mockup/run.py --reset     # reseed the demo data
```
