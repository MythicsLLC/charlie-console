# Phase 4.4 — BI Publisher reports and pod reference data

- **Status:** Approved under the standing instruction to proceed (2026-09-29); built in one pass on request
- **Roadmap:** `docs/PRODUCTION_PLAN.md` §5.2, §10 Phase 4 ("BIP reports")

## Goal

Rules that read reference data (`ref_*`, `hcm_*` tables) stop being skipped:
an administrator registers BI Publisher reports in the **Report Library**,
anyone who may load from a pod runs them on the **Pods** page, and Validate
stages the rows each pod returned.

## Decisions

| Question | Decision |
| --- | --- |
| Which reports | Data-driven: no report paths are built in. Each library entry names the catalog path (`/Custom/Charlie/Lookups.xdo`), the reference table it fills, and fixed parameters. |
| Call | SOAP 1.1 `ExternalReportWSSService.runReport`, with the report's saved `attributeFormat` (`xlsx` by default, or `csv`), WS-Security UsernameToken over HTTPS (plus Basic), through the pinned `OracleClient`. |
| Shape | XLSX uses the first worksheet; CSV uses its first row. The header is matched to the target table's columns (case, spaces and underscores ignored). A missing column fails the load and names it; extra columns are ignored. Values are converted to the column's type. |
| Storage | `pod_reference_data` (one row per pod and table: columns, rows, count, who, when). Loading again replaces it. Capped at 200 000 rows. |
| Who | Report Library: administrators edit, analysts read. Loading: administrators, and analysts allowed to load from that pod (existing `can_load`). |
| Gates | The pod needs a password and a Connected Test (as for pushing). |
| Validation | A rule runs when every reference table it reads is loaded for the workspace's pod; otherwise it is skipped naming the missing tables. |
| Added after 4.4 | Browsing a pod's BIP catalog to pick a report's path (`GET /api/reports/catalog`), and each pod's miscellaneous setup (action codes, status mapping). |

## Plan (TDD, one commit per step, push after each)

1. Models + migration `a0009` (`reports`, `pod_reference_data`).
2. `oracle/bip.py` (`run_report`) and `services/reports.py` (`fit`, `load`, `references_for`), with recorded SOAP responses.
3. Validation stages loaded reference tables.
4. Routes: `/api/reports` (+ `/targets`, `/{id}/try`), `/api/pods/{id}/reference[/{report_id}]`.
5. Web: Report Library page, Pods page reference tiles; E2E.
