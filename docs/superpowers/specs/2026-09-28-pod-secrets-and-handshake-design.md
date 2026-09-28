# Phase 4.1 — Pod secrets and the real Oracle handshake

- **Status:** Approved (2026-09-28)
- **Roadmap:** `docs/PRODUCTION_PLAN.md` §10, Phase 4 ("Vault-backed pod creds, real handshake")
- **Part of Phase 4:** 4.1 secrets + handshake → 4.2 DAT generation → 4.3 HDL push, polling worker, Logs → 4.4 BIP reports. Each part gets its own spec and plan.

## Goal

An administrator stores a pod's service-account password in the console, and
**Test** proves, against the real Oracle HCM pod, that the host is reachable,
the password is accepted and the account can use HCM Data Loader. Every later
Phase 4 part talks to Oracle through the client built here.

## Decisions

| Question | Decision |
| --- | --- |
| Where passwords live | Encrypted in the local PostgreSQL, key in `.env` (ADR 0007). No vault service. |
| How Charlie authenticates to Oracle | HTTP Basic (service account + password) over HTTPS |
| Test pod | A live UAT pod is reachable; it is used through an opt-in test, never in CI |

## 1. Secret storage

**Keyring.** `POD_SECRET_KEYS="v2:<base64 32 bytes>,v1:<base64 32 bytes>"`.
The first key encrypts; every listed key decrypts. Local and test use a fixed,
public development key; any other `ENV` refuses to start with it, or with no
key, or with a key that is not 32 bytes. `deploy.sh` generates `v1:<key>` on
the first `up` that lacks it.

**Cipher.** AES-256-GCM (`cryptography`), a random 96-bit nonce per
encryption, associated data `pod:<id>`: ciphertext copied onto another pod's
row does not decrypt.

**Table `pod_secrets`** (local database): `pod_id` (PK, FK → pods, cascade),
`key_version`, `nonce`, `ciphertext`, `set_by`, `set_at`. Kept apart from
`pods` so pod reads, audit snapshots and API models never carry it.
`pods.secret_set` is dropped; "has a password" is the existence of the row.

**API.** Administrators only.
- `PUT /api/pods/{id}/secret {password}` — stores (or replaces) it. 1–200
  characters. Audited as "set password", with no value.
- `DELETE /api/pods/{id}/secret` — removes it. Audited.
- Never returned by any endpoint. `PodOut` gains `secretSetAt`,
  `secretSetBy`; `secretSet` stays (derived).
- Setting, replacing or clearing the password, or changing the URL or the
  service account, returns the pod to *Not tested*.

**Rotation.** `python -m charlie.pod_secrets rotate` (on the server:
`./deploy.sh pod-secrets rotate`) re-encrypts every row under the first key
and reports how many it moved. Runbook: put the new key first, restart, rotate,
then drop the old key. `python -m charlie.pod_secrets check` decrypts every
row and reports failures without printing anything secret.

**Backups.** The nightly dump holds only ciphertext; `.env` is not in the
backup. `deploy.sh backup` and the runbook say so: store `POD_SECRET_KEYS`
separately (the password manager), or restored pods need their passwords
entered again.

## 2. The Oracle client (`charlie/oracle/`)

`OracleClient(base_url, username, password)`, over `httpx2`:

- **HTTPS only**, the URL's host must be a DNS name or public IP.
- **Connection pinning.** A network backend resolves the host when it
  connects, refuses the connection if *any* resolved address is not public
  (`ipaddress.is_global`), and connects to an address it checked. TLS still
  verifies the certificate against the host name. This closes the DNS
  rebinding gap in today's `probe()`.
- **No redirects** (the Authorization header must not follow them), no proxy
  from the environment.
- Timeouts: 5 s connect, 30 s read. Responses over 5 MB are refused.
- `User-Agent: Mythics-HDL-Console`.
- The password is never logged, audited or put in an error message.

### The handshake

`GET {base}/hcmRestApi/resources/11.13.18.05/dataLoadDataSets?limit=1&onlyData=true`

| Outcome | Pod status | Detail |
| --- | --- | --- |
| 200 | Connected | `HDL REST answered in {ms} ms` |
| 401 | **Rejected** (new) | `The pod rejected the service account's password` |
| 403 | **Rejected** | `Signed in, but {account} lacks the HCM Data Loader role` |
| 3xx | Unreachable | `The pod redirected to {host}; check the URL` |
| other 4xx/5xx | Unreachable | `The pod answered {status}` |
| timeout / network / refused address | Unreachable | the reason, e.g. `Timed out after 5 s` |
| no service account or no password | — (400, no call made) | `Set the service account and its password first` |

`pods` gains `check_detail` (text) and `checked_by`. Each test is audited with
its status and detail.

## 3. Web (Pods page)

- The pod form's password field works: write-only, empty means "keep what is
  stored". Under it: `Stored · set by admin 2 days ago` with **Clear stored
  password**, or `No password stored`.
- The pod card shows the last check's detail line; the status pill has a
  *Rejected* tone. The "Service-account passwords are kept only in the vault"
  hint becomes the truth: "Stored encrypted on this server. Never shown again."
- Overview: "without credentials" counts pods lacking a service account *or* a
  password.

## 4. Testing

- **Unit:** keyring parsing and validation; encrypt/decrypt round trip; wrong
  key version, tampered ciphertext and another pod's AAD all fail; rotation.
- **Client (recorded responses via `httpx2.MockTransport`):** 200, 401, 403,
  302, 500, timeout → the table above. Pinning: private, loopback, link-local
  and mixed public/private resolutions are refused before any byte is sent.
- **API:** set / replace / clear the secret; non-admins get 403; the password
  never appears in any response or audit row; the test endpoint maps outcomes.
- **Live (opt-in):** `pytest -m live_pod` reads `ORACLE_TEST_POD_URL`,
  `ORACLE_TEST_POD_USER`, `ORACLE_TEST_POD_PASSWORD`; skipped otherwise, never
  in CI.
- **E2E:** an administrator stores, sees and clears a password. No Oracle call.

## Out of scope (later Phase 4 parts)

BIP checks (4.4), the `api_calls` log and Logs page (4.3), OAuth (not needed).
