# Phase 5 — Audit, the customer dashboard, and audit export

- **Status:** Built autonomously on the owner's instruction (2026-09-29); decisions below are open to change
- **Roadmap:** `docs/PRODUCTION_PLAN.md` §10 Phase 5 — "Customer sees only their pods, with real history"; §6 (append-only audit, export)

## Decisions

| Question | Decision |
| --- | --- |
| What customers see | Uploads (pushes) into the pods they are linked to (`customer_pods`), read-only: status, steps, counts, who, when. Never workspaces, rules, files, logs or pod credentials. |
| Customer dashboard (`/dashboard`) | One card per linked pod (pushes, succeeded, with errors, failed, last push); cards filter the uploads table; a row opens that upload's status. |
| Audit page (`/audit`, admins and analysts) | **Pushes**: every upload the account can see, filterable by status and text, exportable as CSV. **Activity** (admins only): the append-only `audit_events` trail, filterable by entity, actor and date, exportable as CSV. |
| Export | CSV (UTF-8 with BOM for Excel), same scope and filters as the screen, at most 50 000 rows, audited as `export`. Cells starting with `= + - @` are prefixed with `'` (CSV injection). |
| Scope rules | Admin: everything. Analyst: uploads of workspaces they can open; no Activity. Customer: uploads into their pods only. |
| API | `GET /api/uploads` and `/api/uploads/{id}` open to customers (scoped); starting, cancelling and `/api/logs` stay staff-only. `GET /api/dashboard`. `GET /api/audit/uploads.csv`. `GET /api/audit/events` and `/api/audit/events.csv` (admins). |
