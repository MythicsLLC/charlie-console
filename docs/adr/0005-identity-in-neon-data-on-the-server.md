# 0005. Identity in Neon, customer data on the server

- **Status:** Accepted
- **Date:** 2026-09-27

## Context

The owner wants user configuration kept in Neon (hosted PostgreSQL), and the
application's real data kept in a database on Charlie's own server. The real
data includes customer workbooks and other personal data, pod details,
validation results and the audit trail.

## Decision

**Two databases, each with its own models, migrations and engine.**

| | Identity: **Neon** | App: **PostgreSQL on the Charlie server** |
| --- | --- | --- |
| Env var | `IDENTITY_DATABASE_URL` | `DATABASE_URL` |
| Holds | users, roles, active flag, SSO link (`idp_subject`), UI preferences | sessions, and everything else: pods, workspaces, workbooks, rules, runs, uploads, API call logs, audit |
| Models | `IdentityBase` (`charlie/models/user.py`) | `AppBase` |
| Migrations | `migrations/identity` | `migrations/app` |

- **Sessions stay local.** They are read on every request. In Neon, each click
  would wait on a network round trip, and the app would stop whenever Neon
  did.
- **The user cache** (`charlie/auth/directory.py`) keeps a per-process
  snapshot of each user for `USER_CACHE_SECONDS` (default 60).
  - If Neon can't be reached, the last known snapshot keeps serving, so
    signed-in users carry on.
  - Only a user with no snapshot at all gets a 503.
  - Local writes (theme, sign-in) refresh the snapshot immediately.
- **No cross-database foreign keys.** `auth_sessions.user_id` (and later
  `workspace_members.user_id` etc.) refer to `users.id` by value.
  - `charlie.users deactivate` ends the person's sessions explicitly.
  - Each request re-checks the user anyway, so a deactivation takes effect
    within the cache window at most.
- **Health.** `/api/health/ready` (the container probe) checks only the local
  database, so a Neon incident never restarts the API. `/api/health/identity`
  checks Neon, for monitoring. Poll it rarely: each call wakes a suspended
  Neon compute.
- **Neon connection details.**
  - Use the *direct* connection string with `sslmode=require`.
  - The engine disables server-side prepared statements (PgBouncer-safe),
    recycles connections every 4 minutes (Neon suspends idle computes) and
    keeps a small pool.
- **Order.** Identity migrates before app (`python -m charlie.migrate`).
- **Development and CI** use a second local database (`charlie_identity`) as
  a stand-in for Neon, so the split is exercised everywhere.

## Consequences

- Neon's free and low tiers suspend after inactivity. The first request after
  a quiet period can take a second or two while Neon resumes. The cache hides
  this for users who are already signed in.
- Backups:
  - The nightly backup dumps the local database and files. It also copies the
    Neon identity data, on a best-effort basis.
  - Neon's own point-in-time restore is the primary recovery for identity.
- Reporting that joins people to their work (for example, "runs by user")
  joins in application code, not in SQL.
