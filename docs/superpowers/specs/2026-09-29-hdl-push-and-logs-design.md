# Phase 4.3 — Pushing the .dat to the pod, live status, and Logs

- **Status:** Approved under the standing instruction to proceed (2026-09-29); every decision below is open to change
- **Roadmap:** `docs/PRODUCTION_PLAN.md` §10 Phase 4 ("HDL push + polling worker, Logs"), §5.1 steps 2–5, §9 (feature flags)
- **Part of Phase 4:** 4.1 secrets + handshake → 4.2 DAT → **4.3 push, polling, Logs** → 4.4 BIP

## Goal

From a business object's **Push to cloud** card, an analyst or administrator
sends the stored, current `.dat` (4.2) to the workspace's pod through HCM Data
Loader and watches it land: upload to UCM → submit the data set → import →
load, with live counts. Every call made to the pod is on the **Logs** page.

## Safety (writes into a customer's Oracle HCM)

| Gate | Default | Where |
| --- | --- | --- |
| `HDL_PUSH_ENABLED` | **on** everywhere; `HDL_PUSH_ENABLED=false` is what turns it off | The value lives in a `.env` copied from the example once, so anything but on left a console unable to do what the Oracle integration is for, and changing the example afterwards changed nothing anybody was running. A server set up for a customer's instance is meant to push to it, whatever its `ENV`; what guards a live instance is `HDL_PUSH_TO_PRODUCTION` |
| `HDL_PUSH_TO_PRODUCTION` | **false** | Pods whose environment is *Production* also need this |
| The file | must be the business object's **newest** `.dat` and **not out of date** | 4.2 staleness |
| The pod | must have a password and its last Test must be **Connected** | 4.1 |
| One at a time | one active upload per business object per pod | 409 otherwise |

The UI shows each gate as the Start upload button's blocked reason.

## Decisions

| Question | Decision | Why |
| --- | --- | --- |
| Job runner (ADR row "Open: decide in Phase 4") | A `worker` service in the Compose stack, `python -m charlie.workers`, using **PostgreSQL as the queue** (`SELECT … FOR UPDATE SKIP LOCKED`) | One server, no Redis; the queue is the `uploads` table itself (ADR 0008) |
| UCM route (plan §12.5) | HDL REST `dataLoadDataSets/action/uploadFile` (Base64 zip) | One API, one auth, one role, already proven by the 4.1 handshake |
| File action | `IMPORT_AND_LOAD` | The whole point of the push |
| Resumability | Each step's result is stored (`content_id`, `request_id`); a restarted worker continues from the last completed step, never uploads twice | Crash-safe; no duplicate loads |
| Retries | Network errors, 429 and 5xx: up to 3 tries per call, 2 s / 8 s / 30 s apart. 401/403/other 4xx: fail at once | Transient vs. permanent |
| Polling | Every 5 s for the first minute, then every 30 s; give up watching after 6 h ("Timed out watching"; the data set may still finish in Oracle) | Oracle loads can take long |
| Cancel | Only before the data set is submitted (queued or uploading). After submission the load is Oracle's | No REST call is invented to stop a load |
| What is recorded | Per call: method, path (no query secrets), status, one-line summary, latency, time. **Never** bodies, the file, or credentials | Logs page, plan §4 `api_calls` |
| Visibility | Administrators: all. Analysts: uploads of workspaces they can open. Customers: Phase 5 | Same scoping as runs |
| Oracle response shapes | Parsed tolerantly (`result` as a string or an object with `ContentId`/`RequestId`); pinned by recorded fixtures and checked by the opt-in live-pod test | The docs vary by release |

## Data

- `uploads`: `id`, `workspace_id`, `business_object_id`, `dat_file_id` (FK), `pod_id` (FK), `file_name`, `status` (`Queued`, `In progress`, `Succeeded`, `Completed with errors`, `Failed`, `Cancelled`), `phase` (`build`/`ucm`/`submit`/`import`/`load`), `content_id`, `request_id`, `records`, `imported`, `loaded`, `errors`, `error` (text), `started_by`, `started_at`, `finished_at`, `next_poll_at`, `attempts`, `claimed_by`, `claimed_at`.
- `api_calls`: `id`, `upload_id` (FK, cascade), `pod_id`, `method`, `path`, `status` (nullable: no answer), `summary`, `latency_ms`, `at`.

## API

- `POST /api/uploads {workspaceId, businessObjectId}` → the upload (201) or 409/403 with the gate that stopped it. Audited `push`.
- `GET /api/uploads?workspaceId=&businessObjectId=` → summaries, newest first.
- `GET /api/uploads/{id}` → the mockup's shape: `status, phase, steps[{key,label,state,startedAt,finishedAt,detail}], counts{records,imported,loaded,errors}, contentId, requestId, startedBy, startedAt, finishedAt, durationSeconds`.
- `POST /api/uploads/{id}/cancel` → only while Queued/uploading.
- `GET /api/logs?errorsOnly=&uploadId=` → calls newest first (≤ 1000), with the upload's file, pod, business object and workspace.

## Web

- **Push to cloud** card: last push's status pill and result line, and **Start upload** itself (blocked with the gate's reason) — the push is started from the card, not from behind a dialog.
- **Upload to Cloud** panel, in place under the cards (Part B §B4 "Push to cloud dialog", on the page rather than over it): the waiting file, the live step list polled every 2 s while running, what the load kept, and the earlier pushes. The last step of a component's journey hands over to it.
- **Logs** page (`/logs`, `/logs/:uploadId`): method chip, status coloured 2xx vs 4xx+, **Errors only** toggle with count, newest first.

## Testing

- Client functions against recorded responses (upload, submit, status in progress / success / error).
- Engine: every step transition with a fake client; resume after a crash at each step; retries; 401 fails fast; cancel rules; polling schedule; timeout.
- Worker: claim with SKIP LOCKED (PostgreSQL), one upload never processed by two workers.
- API: every gate; visibility; logs never contain the password or file content.
- E2E: the dialog shows the right blocked reason (push disabled in the CI stack); Logs page renders and filters. The live push is proven with the opt-in live-pod test.
