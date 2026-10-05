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
| Which reports | Data-driven: no report paths are built in. Each library entry names the catalog path (`/Custom/Charlie/Lookups.xdo`), the table it fills, and fixed parameters. |
| Call | SOAP 1.1 `ExternalReportWSSService.runReport`, with the report's saved `attributeFormat` (`xlsx` by default, or `csv`), WS-Security UsernameToken over HTTPS (plus Basic), through the pinned `OracleClient`. |
| Shape | XLSX uses the first worksheet; CSV uses its first row. The header is matched to the table's columns (case, spaces and underscores ignored). Values are converted to the column's type. Revised below: nothing about a report's columns fails the load. |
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

## Revision (2026-09-30) — a table per report

Fitting every report into one of seven built-in reference tables refused
perfectly good reports: *"The report's columns don't fit ref_lookup; missing:
lookup_type, lookup_code"*. A customer's "lookups" report returns the columns
their consultant wrote, and no built-in shape describes them.

| Question | Decision |
| --- | --- |
| The table | Each report fills a table of its own, `rpt_<report name>` (`Lookup values` → `rpt_lookup_values`), unique across the library. An administrator may name it instead, including naming a built-in reference table to fill that one. |
| Where the name lives | On the report (`reports.table_name`). It is what `pod_reference_data` is keyed by, what rules read, and what Validate stages, so it is stored once rather than worked out wherever it is needed. Renaming it takes the rows pods already loaded with it. |
| The columns | Whatever the report returned: recorded on the report (`reports.columns`, with the header each came back under) the first time it runs, whether it was loaded or only tried, and with the rows it filled (`pod_reference_data.columns`). A header becomes a column name the way an attribute does (`Lookup Type` → `lookup_type`); two headers that read the same are one column. |
| Types | A column is a `date` when every value is plainly one, and text otherwise. A number kept as text still compares and casts, while a person number read as a number loses its leading zeros and a `Y` read as a flag stops being the `Y` the report sent. A built-in reference table keeps its own declared types. |
| Built-in tables | Still offered (`GET /api/reports/targets`), and a report pointed at one fills it: those columns keep their types, one the report left out comes back empty rather than failing the load, and anything else it returned is added. |
| Validation | Every library report's table is in the schema rules are written against, alongside the built-ins, so a rule can read data no built-in describes. A rule is still skipped until the pod has loaded every reference table it reads. |
| Migration | `a0014`, additive: `target_table` stays as the previous build wrote it (plan §9), and a report that filled a built-in table keeps filling it. |
