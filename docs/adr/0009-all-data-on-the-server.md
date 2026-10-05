# 0009. All data on the server's own PostgreSQL

- **Status:** Accepted
- **Date:** 2026-09-29
- **Supersedes:** the identity half of [0005](0005-identity-in-neon-data-on-the-server.md)

## Context

ADR 0005 kept identity (users, roles, SSO links, preferences) in Neon and
everything else on the server. The owners want all data on the AI server:
one place to secure, back up and restore, and no dependency on an outside
database to sign in.

## Decision

- Identity lives in a second database, `charlie_identity`, in the server's
  own PostgreSQL (the same instance as `charlie`). The two stay separate
  databases with separate migration trees, so the code is unchanged: only
  `IDENTITY_DATABASE_URL` moves.
- `IDENTITY_DATABASE_URL` empty (the default) means that local database;
  Compose supplies the URL. Setting it still points identity elsewhere
  (Neon), for anyone who needs that.
- `deploy.sh up` creates `charlie_identity` when it is missing, including on
  a server whose volume predates this decision.
- `deploy.sh identity-from-neon` moves an existing Neon identity database
  once: it copies it (pg_dump | pg_restore), and only after the copy
  succeeds empties `IDENTITY_DATABASE_URL` (keeping the old `.env` as
  `.env.before-identity-move`).
- Backups dump both databases; `deploy.sh restore` restores both. CI runs the
  production stack in this mode and its restore drill checks users come back.

## Consequences

- Signing in no longer needs the internet; the user cache (ADR 0005) still
  spares a query per request.
- Neon's point-in-time restore no longer covers identity: the nightly
  backups do, and they must be copied off the server (infra/prod/README.md).
