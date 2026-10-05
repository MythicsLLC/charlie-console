# 0007. Pod passwords encrypted in the local PostgreSQL

- **Status:** Accepted
- **Date:** 2026-09-28

## Context

Phase 4 connects to customers' Oracle HCM pods with each pod's service
account. The plan (§6) says pod passwords live "only in the vault". Charlie
runs as one Compose stack on one server (ADR 0006), with no vault service,
and the hosting question (plan §12.1) is still open.

## Decision

- Passwords are sealed with **AES-256-GCM** and stored in `pod_secrets`, a
  table of their own beside `pods`, in the local PostgreSQL. Each seal has a
  random 96-bit nonce and the associated data `pod:<id>`.
- The key comes from `POD_SECRET_KEYS`, a keyring
  (`v2:<base64 32 bytes>,v1:<base64 32 bytes>`) in `infra/prod/.env`: the
  first key encrypts, every key decrypts. `deploy.sh` generates it; outside
  `ENV=local|test` the API refuses to start with the development key.
- Passwords are write-only through the API, never logged or audited, and only
  decrypted in memory when a call to the pod needs them.
- Rotation: add a new key in front, restart, `./deploy.sh pod-secrets rotate`,
  drop the old key (docs/runbooks/pod-credential-rotation.md).

Rejected: an OpenBao/Vault container (unseal procedure, its own backups and a
new failure point on one box); a cloud KMS (ties us to a hosting choice not
yet made, and needs cloud credentials on the server).

## Consequences

- Backups hold only ciphertext. The keyring is **not** in them: it is kept in
  the password manager. A restore without it needs every pod password entered
  again (Test says so, pod by pod).
- Anyone with both the database and `.env` can read the passwords; the same
  was true of the database password already. Host disk encryption (ADR 0006)
  still applies.
- Moving to a vault later changes only `charlie.services.secrets`: callers use
  `store`, `reveal` and `clear`.
