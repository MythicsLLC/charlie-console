# Pod Secrets and the Real Oracle Handshake — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Administrators store a pod's service-account password encrypted on the server, and **Test** runs an authenticated HDL handshake against the real Oracle pod.

**Architecture:** AES-GCM encryption with a versioned keyring from settings (`charlie/services/secrets.py`), ciphertext in a `pod_secrets` table beside `pods`. A hardened `httpx2` client in `charlie/oracle/` pins each connection to a validated public address and never follows redirects. The pods router gains write-only secret endpoints, and its test endpoint runs the handshake.

**Tech Stack:** FastAPI, SQLAlchemy 2, Alembic, `cryptography` (AESGCM), `httpx2`/`httpcore2`, React + TanStack Query, Playwright.

**Spec:** `docs/superpowers/specs/2026-09-28-pod-secrets-and-handshake-design.md`

## Global Constraints

- Keyring format: `POD_SECRET_KEYS="v2:<base64 32 bytes>,v1:<base64 32 bytes>"`; first key encrypts, all decrypt; 32-byte keys only.
- AES-256-GCM, random 96-bit nonce, associated data `pod:<id>`.
- Outside `ENV=local|test`: refuse to start with the development key or no key.
- Handshake: `GET {base}/hcmRestApi/resources/11.13.18.05/dataLoadDataSets?limit=1&onlyData=true`.
- Timeouts 5 s connect / 30 s read; responses over 5 MB refused; no redirects; no env proxies; `User-Agent: Mythics-HDL-Console`.
- The password never appears in a response, log, audit row or error message.
- UI copy says "Mythics", never "Charlie" (internal identifiers keep `charlie`).
- Commit only on `dev`; run `git status -sb` before each commit.

## Review Focus

1. A URL whose host resolves to both a public and a private address → refused, no bytes sent (Task 3 test `test_mixed_resolution_is_refused`).
2. A password with non-ASCII characters (`pässwörd€`) → stored, decrypted and sent as UTF-8 Basic auth (Task 1 and Task 3 tests).
3. The pod URL with a trailing slash or path (`https://x.example/`) → handshake URL has no double slash (Task 3 `test_base_url_is_normalised`).
4. Restoring a backup on a server whose keyring lacks the key version → decrypt fails with a clear "key v1 is not in POD_SECRET_KEYS" error, and Test says to re-enter the password rather than crashing (Task 1 and Task 4 tests).
5. Editing a pod without touching the password field → the stored password is kept (Task 6 web behaviour: empty field sends nothing; Task 4 PATCH never touches secrets).

---

### Task 1: Keyring and cipher

**Files:**
- Create: `apps/api/charlie/services/secrets.py`
- Modify: `apps/api/charlie/config.py` (setting + validator), `apps/api/pyproject.toml` (explicit `cryptography`)
- Test: `apps/api/tests/test_secrets.py`

**Interfaces:**
- Produces: `Keyring.parse(text: str) -> Keyring`; `Keyring.encrypt(plaintext: str, aad: str) -> Sealed`; `Keyring.decrypt(sealed: Sealed, aad: str) -> str`; `Sealed(key_version: str, nonce: bytes, ciphertext: bytes)`; `SecretError(Exception)`; `DEV_KEYRING: str`; `get_keyring(settings) -> Keyring`.

- [ ] Step 1: tests — round trip incl. `pässwörd€`; wrong AAD fails; tampered ciphertext fails; unknown version fails naming the version; parse rejects empty, bad base64, 16-byte key, duplicate versions; first key encrypts; production settings refuse `DEV_KEYRING` and empty.
- [ ] Step 2: run, expect ImportError.
- [ ] Step 3: implement (code as in the repository after this task; AESGCM from `cryptography.hazmat.primitives.ciphers.aead`).
- [ ] Step 4: run `uv run pytest tests/test_secrets.py tests/test_platform.py -q --no-cov` → pass.
- [ ] Step 5: commit `feat(api): pod secret keyring (AES-GCM, versioned keys)`.

### Task 2: Storage — model, migration, seed

**Files:**
- Modify: `apps/api/charlie/models/core.py` (`PodSecret`, `Pod.secret`, `Pod.check_detail`, `Pod.checked_by`, drop `Pod.secret_set`, `PodStatus.rejected = "Rejected"`), `apps/api/charlie/models/__init__.py`, `apps/api/charlie/seed.py`
- Create: `apps/api/migrations/app/versions/a0006_pod_secrets.py`
- Modify: `apps/api/charlie/services/secrets.py` (`store`, `reveal`, `clear`)
- Test: `apps/api/tests/test_secrets.py`

**Interfaces:**
- Consumes: `Keyring` (Task 1).
- Produces: `store(db, keyring, pod: Pod, password: str, by: str) -> None`; `reveal(keyring, pod: Pod) -> str | None` (raises `SecretError`); `clear(pod) -> bool`.

Migration: create `pod_secrets`; add `check_detail` (Text, default ''), `checked_by` (String 120, default ''); drop `secret_set`; on PostgreSQL `ALTER TYPE pod_status ADD VALUE IF NOT EXISTS 'Rejected'`. Downgrade: map `Rejected`→`Unreachable`, re-add `secret_set` = row exists, drop the new columns and table.

Seed: pods whose seed entry has `secret_set: true` get an encrypted placeholder (`"demo-only-not-a-real-password"`), so the demo overview is unchanged.

- [ ] Step 1: tests — store then reveal; replace keeps one row with new `set_by`; clear; ciphertext copied to another pod fails; no plaintext bytes in the row.
- [ ] Step 2–4: implement, run `uv run pytest -q --no-cov` (whole suite: migration round trip in conftest).
- [ ] Step 5: commit `feat(api): pod_secrets table; pods record the last check`.

### Task 3: Oracle client with pinned connections

**Files:**
- Create: `apps/api/charlie/oracle/__init__.py`, `apps/api/charlie/oracle/net.py`, `apps/api/charlie/oracle/client.py`
- Test: `apps/api/tests/test_oracle_client.py`

**Interfaces:**
- Produces:
  - `net.check_url(url: str) -> str` (host; raises `UnsafeTarget` for non-HTTPS/private literal)
  - `net.PublicOnlyBackend(resolve=socket.getaddrinfo)` — httpcore2 `NetworkBackend`
  - `client.OracleClient(base_url, username, password, *, transport=None)` context manager; `.get(path, params) -> httpx.Response`
  - `client.handshake(client: OracleClient) -> Handshake`; `Handshake(status: PodStatus, detail: str)`; `HDL_DATASETS = "/hcmRestApi/resources/11.13.18.05/dataLoadDataSets"`

- [ ] Step 1: tests (MockTransport): 200→Connected with ms; 401→Rejected password; 403→Rejected role naming the account; 302→Unreachable naming the redirect host, and redirect not followed; 500→Unreachable; timeout→Unreachable "Timed out"; Basic auth header is UTF-8 of `user:pässwörd€`; base URL `https://x.example/` normalised; response over 5 MB refused. Backend: private, loopback, link-local, mixed public+private refused with no connect attempt; public connects to the checked IP.
- [ ] Step 2–4: implement, run `uv run pytest tests/test_oracle_client.py -q --no-cov`.
- [ ] Step 5: commit `feat(api): Oracle client — pinned public connections, no redirects, HDL handshake`.

### Task 4: Pods API — secrets and the real test

**Files:**
- Modify: `apps/api/charlie/routers/pods.py` (remove `probe`/`_public_https_host`; add `PUT/DELETE /{id}/secret`; test runs handshake; status resets), `apps/api/charlie/schemas/core.py` (`PodOut.secret_set_at`, `secret_set_by`, `check_detail`, `checked_by`; `PodSecretIn`), `apps/api/charlie/routers/overview.py`
- Test: `apps/api/tests/test_core.py` (replace the probe tests), `apps/api/tests/test_pod_secrets_api.py`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces (HTTP): `PUT /api/pods/{id}/secret {password}` → `PodOut`; `DELETE /api/pods/{id}/secret` → `PodOut`; `POST /api/pods/{id}/test` → `PodOut` with `checkDetail`.

- [ ] Step 1: tests — admin sets/replaces/clears; analyst 403; password absent from every response and audit row; test without password → 400 and no call; test maps handshake results (monkeypatched `pods_router.handshake_pod`); undecryptable secret → Unreachable with "re-enter the password"; URL/service-account change and secret change reset status; overview counts pods missing a password.
- [ ] Step 2–4: implement; run the whole API suite + ruff + mypy.
- [ ] Step 5: commit `feat(api): store pod passwords and test pods against Oracle`.

### Task 5: Operations — rotation CLI, deploy, docs

**Files:**
- Create: `apps/api/charlie/pod_secrets.py` (`rotate`, `check`, `main`), `docs/adr/0007-pod-secrets-encrypted-in-postgres.md`, `docs/runbooks/pod-credential-rotation.md`
- Modify: `infra/prod/deploy.sh` (generate `POD_SECRET_KEYS`, `pod-secrets` command, backup warning), `infra/prod/.env.example`, `.env.example`, `docs/adr/README.md`, `docs/runbooks/README.md`, `infra/prod/README.md`
- Test: `apps/api/tests/test_cli.py`

- [ ] Step 1: test — rotate moves v1 rows to v2 and reports the count; check reports an undecryptable pod by name only.
- [ ] Step 2–4: implement; `bash -n infra/prod/deploy.sh`.
- [ ] Step 5: commit `feat(ops): rotate and check pod secrets; deploy generates the keyring`.

### Task 6: Web — Pods page and E2E

**Files:**
- Modify: `apps/web/src/api/core.ts`, `apps/web/src/pages/PodsPage.tsx`, `packages/ui/src/components.tsx` (Rejected tone), `apps/web/src/app/App.test.tsx`
- Create: `e2e/tests/phase4.spec.ts`

- [ ] Step 1: e2e — admin opens a pod, types a password, saves: "Stored · set by admin"; edits again without typing: still stored; clears: "No password stored". The password never appears in the page.
- [ ] Step 2–4: implement; `pnpm lint && pnpm format:check && pnpm typecheck && pnpm test && pnpm build`.
- [ ] Step 5: commit `feat(web): store pod passwords; show what the last check found`.

### Task 7: Live pod test (opt-in)

**Files:**
- Create: `apps/api/tests/test_live_pod.py`
- Modify: `apps/api/pyproject.toml` (`markers`, `-m "not live_pod"` in addopts)

- [ ] Step 1: test runs `handshake` against `ORACLE_TEST_POD_URL` with the user/password env vars, asserts Connected; skipped unless all three are set.
- [ ] Step 2: `uv run pytest -m live_pod` locally with the real pod.
- [ ] Step 3: commit `test(api): opt-in handshake against a live pod`.
