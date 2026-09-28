# 0001. Stack and repository layout

- **Status:** Accepted
- **Date:** 2026-09-27

## Context

The production plan (§3) recommends React + TypeScript for the web app and
FastAPI for the API, with PostgreSQL, and leaves "React or framework-free
TypeScript" as open question 6. The mockup is vanilla ES modules plus a
standard-library Python server.

## Decision

- **Web:** React 19, TypeScript, Vite, React Router, TanStack Query.
- **API:** Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2, Alembic, PostgreSQL 16.
- **One repository**, laid out as in plan §8.1:
  - `apps/web` and `packages/ui` are a **pnpm workspace** (root `package.json`);
  - `apps/api` is a **uv** project with its own lockfile;
  - `mockup/` stays frozen as the reference.
- **TypeScript is pinned to 6.0.x** until `typescript-eslint` supports the
  native TypeScript 7 compiler.
- The API's JSON is camelCase (Pydantic alias generator); Python stays snake_case.

## Consequences

- Two package managers (pnpm, uv), each with a committed lockfile. CI runs
  them as separate jobs.
- Unit tests run against SQLite for speed; CI runs the same suite against
  PostgreSQL via `TEST_DATABASE_URL`. Anything PostgreSQL-specific (jsonb,
  per-run schemas in Phase 3) must be covered by the PostgreSQL run.
