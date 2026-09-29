# HDL Push, Live Status and Logs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Push a business object's stored `.dat` into its pod through HCM Data Loader from a crash-safe worker, show it live, and log every call.

**Architecture:** `uploads` rows are the queue. `charlie/oracle/hdl.py` wraps the three HDL REST calls on top of `OracleClient` and records each call. `charlie/services/push.py` advances one upload by one step (pure, testable with a fake client). `charlie/workers/__main__.py` claims due uploads (`FOR UPDATE SKIP LOCKED`) and advances them. `charlie/routers/uploads.py` starts, lists, shows and cancels uploads and serves the logs. The web ports the mockup's push dialog and Logs page.

**Tech Stack:** FastAPI, SQLAlchemy, Alembic, httpx2, React + TanStack Query, Playwright.

**Spec:** `docs/superpowers/specs/2026-09-29-hdl-push-and-logs-design.md`

## Global Constraints

- `HDL_PUSH_ENABLED` default false; `HDL_PUSH_TO_PRODUCTION` default false.
- Never record request/response bodies, file bytes or credentials in `api_calls`, audit rows or logs.
- Action calls send `Content-Type: application/vnd.oracle.adf.action+json`.
- A step's result (`content_id`, `request_id`) is written before the next step starts; a resumed upload never repeats a completed step.
- Retries: network/429/5xx up to 3 tries (2 s, 8 s, 30 s); other 4xx fail at once.
- Poll every 5 s for the first 60 s, then 30 s; stop watching after 6 h.
- Migrations additive only (rollback rule).
- Commit on `dev`, `git status -sb` first; push after each task, never while a pipeline run is in flight.

## Review Focus

1. The worker dies after `uploadFile` answered but before `content_id` was saved → on resume it uploads again (one orphan UCM file, never a double *load*). Test: `test_resume_after_upload_answered_but_unsaved_uploads_again_but_submits_once`.
2. `createFileDataSet` answers 5xx after Oracle actually accepted it → retrying could submit twice. Rule: submit is **not** retried on 5xx/timeout; the upload fails with "Submitted state unknown — check the pod". Test: `test_submit_is_never_retried`.
3. The pod's password is cleared or the pod goes untested while an upload is queued → the upload fails with the reason rather than using stale credentials. Test: `test_a_queued_upload_rechecks_the_gates`.
4. Two workers → one upload advanced by exactly one (PostgreSQL). Test: `test_two_workers_never_share_an_upload` (skipped on SQLite).
5. A status payload with unexpected fields or missing counts → treated as in progress, never as success. Test: `test_unknown_status_is_not_success`.

---

### Task 1: Data and settings
`models/uploads.py` (`Upload`, `ApiCall`, `UploadStatus`), migration `a0008_uploads.py`, `config.py` (`hdl_push_enabled`, `hdl_push_to_production`), `.env` examples. Tests: settings defaults; migration round trip (suite).

### Task 2: HDL calls (`charlie/oracle/hdl.py`)
`OracleClient.post_action(path, body) -> Reply`; `upload_file(client, file_name, zip_bytes) -> str`; `create_data_set(client, content_id) -> str`; `data_set_status(client, request_id) -> DataSetStatus`; `Recorder` protocol `(method, path, status, summary, latency_ms)`; `zip_dat(name, data) -> bytes`. Tests with recorded responses incl. tolerant parsing and unknown statuses.

### Task 3: The engine (`charlie/services/push.py`)
`start(db, user, workspace, bo, settings) -> Upload` (gates); `advance(db, upload, connect, now) -> None` (one step); `snapshot(upload, calls) -> dict` (mockup shape). Tests: every transition, resume at each step, retries, fail-fast, submit never retried, cancel rules, polling schedule, timeout, gates rechecked.

### Task 4: The worker
`charlie/workers/__main__.py` loop (`claim_due`, `run_once`), `infra/compose.yaml` + `infra/prod/compose*.yaml` `worker` service, `deploy.sh` status list, ADR 0008. Tests: `run_once` advances due uploads only; claim is exclusive (PostgreSQL).

### Task 5: API
`routers/uploads.py`: POST/GET/GET one/cancel, `GET /api/logs`. Tests: gates, visibility, shapes, logs filtering, no secrets.

### Task 6: Web — push dialog and card
`api/uploads.ts`, `features/journey/PushDialog.tsx`, BoScreen card. E2E: blocked reason when push is disabled.

### Task 7: Web — Logs page
`pages/LogsPage.tsx`, routes. E2E: renders, Errors only toggle.

### Task 8: Opt-in live push
`tests/test_live_pod.py`: pushes a one-row file only when `ORACLE_TEST_POD_ALLOW_LOAD=1` is also set.
