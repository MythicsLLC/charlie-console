# Lookups and transformations come from the pod

- **Status:** Design approved in conversation (2026-10-07); awaiting spec review
- **Roadmap:** `docs/PRODUCTION_PLAN.md` §2 (Journey), step 2 of the nine-step
  component journey
- **Migration:** `a0019_pod_attribute_facts`, additive per §9

## Goal

The `Lookup` and `Transform` cells in a workspace's attribute grid show what
the customer's own pod says, and the lookup cell opens the values behind it.

Today both cells are decoration. `ComponentAttribute.lookup` and
`.transformation` (`models/journey.py:41-42`) are written by exactly one
caller — `seed.py:119-120`, reading `lookupValue` and `dataTransformation` out
of `mockup/data/seed.json`. The golden-template upload echoes whatever is
already stored. Clicking the lookup chip opens a dialog that says its values
"load from the pod with the Oracle integration (Phase 4)" (`Steps.tsx:280`)
and shows nothing.

Worse, the seeded transformation text is not true. `seed.json` claims
`Trim leading/trailing spaces` for attributes that nothing trims: no code path
in `services/transform.py` trims a value. A cell that describes a
transformation the loader does not perform is worse than an empty cell.

Two reports a customer already runs carry everything needed, and the Report
Library, the per-pod batch loader and the staging path for them are built.

## What the two reports contain

Profiled from `Testing_Erpejir_LookupData.xlsx` and
`Testing_Erpejir_MandatoryFields.xlsx`, one instance's output.

**The lookup report** — 60 667 rows, 12 columns:
`LOV_Type · BO_NAME · COMP_NAME · HDL_Attribute_Name · CODE_Name · Value ·
Meaning · Description · Enabled_Flag · Effective_Date · Country · DFF_Name`.

It holds two populations that attach to an attribute differently:

| Scope | `LOV_Type` | Rows | Joins on |
| --- | --- | --- | --- |
| Component-scoped | Manage Common Lookup, Manage Independent ValueSets | 12 776 | BO + component + attribute |
| Pod-wide setup | Manage City, Departments, Jobs, Locations, Country, Legislation Codes, Action Reasons, Legal Employers, Grades, Actions, State, Legal Entities, Job Families, Positions, Business Units | 47 891 | attribute name alone |

The 15 setup types leave `BO_NAME` and `COMP_NAME` blank on every row. 494
distinct `CODE_Name`; the largest, `TownOrCity`, has 40 629 values. Twenty
BO/component/attribute triples bind to two `CODE_Name`s.

**The mandatory-fields report** — 61 393 rows, 7 columns:
`BO HDL File Name · Component Name · HDL Attribute Name · Required ·
User Key Names · Data Type · Helper_Text`.

It is the instance's whole HDL attribute dictionary: 50 266
BO/component/attribute triples over 336 business objects and 1309 components.
Its grain is one row per attribute *per user key* — up to 25 rows for one
attribute. `Required` is Yes on 12 728 rows. `Data Type` is VARCHAR 28 410,
NUMBER 24 275, blank 4790, DATE 3340, TIMESTAMP 243, CLOB 216, BLOB 119.
`Helper_Text` has two distinct values and is blank on 58 860 rows.

**They agree.** Every one of the 12 776 component-scoped lookup rows resolves
to a triple the mandatory report declares — no orphans. Of the pod-wide setup
rows, 47 806 of 47 891 match on attribute name; the 85 that do not are one
name, `LegalEntity`. Fifteen of the sixteen setup attribute names appear in
more than one component (`Country` in 43, `GradeCode` in 27, `ActionCode` in
17), which is the point: every component with a `Country` attribute should
offer the instance's country list.

## Decisions

| Question | Decision |
| --- | --- |
| Who owns the attribute list | The catalog, unchanged. The golden template (`f3a0d5d`) keeps deciding which attributes exist and in what order. These reports overlay what the instance says about attributes the catalog already knows; they do not create attributes. Promoting 50 266 pod-specific rows into the global catalog would collide with both the template upload and `AttributeOverride`, and would turn the 29 and 123 conflicts below into correctness bugs. |
| How a report is recognised | By the shape its last run returned, not by its name. `Report.columns` already records that shape (`reports.remember`), so a projection runs when a loaded report's columns match one of the two signatures. A customer may name the report anything, rename it, or hold several; nothing hardcodes `Testing_Erpejir_*`. |
| Where the rows are kept | Two new tables, beside `pod_reference_data` rather than instead of it. That JSON column is what `reports.references_for` stages into the rule sandbox, so rules keep reading these reports exactly as today. The projection is written in the same transaction as `reports.store`, so the two cannot drift. |
| Why not read the JSON | `pod_reference_data.rows` is a single `Json` value. These two reports are ~122 000 rows per pod, 15–20 MB, and one lookup alone has 40 629 values. A searchable popup cannot deserialise that per request. |
| Where projecting runs | The worker, with the load. `a0015` recorded report loading as work "which no request may be held open for", and 122 000 rows is the same case. |
| Conflicting `Required` (123 triples) | Required if any row says Yes. A false mandatory costs an analyst a glance; a missed one costs a failed load. |
| Conflicting `Data Type` (29 triples) | Keep the distinct set, display the most frequent, mark the row ambiguous so the grid can say so. Silently picking one hides a real disagreement in the instance. |
| Blank `Data Type` (4790 rows) | Left blank; the cell falls back to the catalog's type. The report not knowing a type is not the instance saying there is none. |
| What fills the Transform cell | Text derived from the instance's `data_type` through the same type-to-behaviour table `services/transform.py` reads. The cell is generated, never stored as free text, so the label and the loader cannot disagree. This is what replaces the untrue seeded strings. |
| Attributes with two lookups (20 triples) | Both. The cell shows the first with a `+1` affordance; the popup groups by `Code_Name`. The mockup's modal already carries a `Code_Name` column (`workspaceDetail.js:586`), which only earns its place when there is more than one. |
| Who wins | `AttributeOverride` outright, then the pod, then the catalog. An administrator's explicit decision is never overruled by a report. |
| What Validate reads | Unchanged. Rules keep reading the staged reference tables. This work changes what the workspace shows, not how rules execute. |
| Scope of the API | Workspace-scoped, not pod-scoped. A workspace knows its pod, and the journey router already checks workspace access; routing the popup through `/pods/...` would make an analyst need pod permissions to see a lookup. |

## The tables

`a0019_pod_attribute_facts`, both keyed by pod and cascading with it.

### `pod_attribute_lookups`

One row per value, at the report's own grain.

| Column | Type | Why |
| --- | --- | --- |
| `id` | integer, PK | |
| `pod_id` | FK → `pods`, CASCADE | rows die with the pod |
| `lov_type` | varchar(60) | which of the 17 populations; what decides the join below |
| `bo_name` | varchar(120) | blank for the 15 setup types |
| `component_name` | varchar(120) | blank for the 15 setup types |
| `attribute_name` | varchar(120) | `HDL_Attribute_Name` |
| `code_name` | varchar(120) | the lookup itself |
| `value` | varchar(240) | the code an analyst must load |
| `meaning` | varchar(240) | |
| `description` | text | blank on 14 849 rows |
| `enabled_flag` | varchar(1) | `Y`/`N`/`A`, blank on 41 557 rows; varchar not boolean, as `a0017` recorded for Fusion flags |
| `effective_date` | varchar(20) | kept as returned: the report emits `0001/01/01`, which is not a date Postgres will take |
| `country` | varchar(120) | multi-valued in the data (`+AE,+KW`), so not a code column |
| `dff_name` | varchar(60) | blank on 60 434 rows |
| `batch_at` | timestamptz | the batch that loaded it, so freshness matches `pod_reference_data` |

Indexed on `(pod_id, code_name)` and `(pod_id, attribute_name)`.

### `pod_attribute_metadata`

One row per BO/component/attribute triple — the report's attribute × user-key
grain collapsed, because the workspace wants one row carrying the key list.

| Column | Type | Why |
| --- | --- | --- |
| `pod_id` | FK → `pods`, CASCADE, PK | |
| `bo_name` | varchar(120), PK | |
| `component_name` | varchar(120), PK | |
| `attribute_name` | varchar(120), PK | |
| `required` | boolean | Yes if any row for the triple says Yes |
| `data_type` | varchar(20) | the most frequent of the set |
| `data_types` | jsonb | every distinct type the triple's rows gave, so a disagreement can be shown rather than only flagged; one entry for the 50 237 triples that agree |
| `data_type_ambiguous` | boolean | true for the 29 triples that disagree; derivable from `data_types`, kept so the grid can filter without unpacking jsonb |
| `user_key_names` | jsonb | the distinct `User Key Names` for the triple, in report order |
| `helper_text` | varchar(240) | |
| `batch_at` | timestamptz | |

## How a cell gets its value

| Field | 1st | 2nd | 3rd |
| --- | --- | --- | --- |
| Required, Key, Include | `AttributeOverride` | pod metadata | catalog |
| Lookup | — | pod lookups | `ComponentAttribute.lookup` |
| Transform | — | derived from pod `data_type` | `ComponentAttribute.transformation` |

The lookup resolves in two steps, in this order:

1. component-scoped — `bo_name` + `component_name` + `attribute_name`;
2. pod-wide setup — `attribute_name` alone, where `bo_name` is blank.

Both steps are needed: `LegislationCode` on `PersonName` matches on all three,
while `TownOrCity`'s 40 629 rows name no component at all.

A pod with no load yet shows the catalog's values, as now. Nothing in the grid
becomes empty because a report has not been run.

## The API

Both extend `routers/journey.py`.

`GET /workspaces/{id}/components/{component_id}/attributes` — the existing
endpoint. `AttributeOut` gains:

- `lookups: list[str]` — the `code_name`s resolved for the attribute, ordered
  by `code_name` so the cell does not change between two loads of the same
  data, empty when none; `lookup` keeps its meaning as the first of that
  order, so an older build's reader still works (§9);
- `lookup_source: "component" | "setup" | "catalog"`;
- `transformation` — now generated, same field;
- `instance_data_type: str | None` and `data_type_ambiguous: bool`;
- `instance_loaded_at: datetime | None` — the projected rows' `batch_at`, the
  same moment `pod_reference_data` reports for that batch; null when the pod
  has no load, or when its load was shaped differently.

`GET /workspaces/{id}/attributes/{attribute_id}/lookup-values` — new, for the
popup. Takes `code_name` (optional; omitted means every lookup resolved for
the attribute), `q` (matches `value` or `meaning`), `page`, `page_size`.
Returns `code_name, value, meaning, enabled_flag, effective_date` per row with
a total, plus the pod name and `batch_at` for the freshness line. Paged and
searched in SQL — `TownOrCity` is not sendable.

## The popup

As the mockup draws it (`workspaceDetail.js:578`): titled
`Lookup values for {attribute}`, a table of
`Code_Name · Value · Meaning · Enabled_Flag · Effective_Date`, a Close button.
Grouped by `Code_Name` where an attribute has two.

Two changes the real data forces:

- **A search box and paging.** The mockup scrolls a short sample at 360px. One
  lookup here has 40 629 values.
- **Two empty states, not one.** The mockup has "No sample values captured for
  this lookup." That conflates *this pod has never loaded the report* — which
  an analyst fixes by running it — with *the lookup came back with no values*,
  which is the instance's answer. They read differently and say different
  things.

The transform popup keeps its shape and gains the instance's facts: the
derived text, the data type it came from, whether that type was ambiguous,
`Required`, and the user keys. Its line "Applied while loading …, before the
record is written to the staging table" becomes true for the first time,
because the text is now generated from what the loader does.

## Errors and edges

- **A report loaded, but shaped differently.** No projection; the grid falls
  back to the catalog and `instance_loaded_at` stays null. A customer's report
  returning unexpected columns must not empty the grid.
- **A partly-loaded batch.** The two reports finish minutes apart. Rows are
  projected per report as each lands; `batch_at` says whether the two are in
  step, as `pod_reference_data` already does.
- **A failed load.** Previous rows stay, as `reports.load` already guarantees.
- **An attribute the instance does not know.** 85 lookup rows name
  `LegalEntity`, which the dictionary has no triple for. Projected as a
  pod-wide setup row; it resolves if a catalog attribute has that name, and is
  otherwise unused. It is not an error.
- **Re-running a report** replaces that pod's projected rows for it, matching
  `store`'s replace-what-the-pod-had behaviour.

## Testing

- **Unit** — the two parsers and the collapse: the setup/component split by
  `LOV_Type`, the user-key collapse, the `Required`-any-Yes and most-frequent
  `data_type` rules, the ambiguity flag, blank types.
- **Unit** — resolution: component-scoped wins over setup, setup matches by
  name, catalog fallback, `AttributeOverride` beating the pod, and the derived
  transform text agreeing with `services/transform.py` for every type in the
  table. That last one is the test that keeps the cell honest.
- **API** — the extended attributes endpoint and the paged search on
  PostgreSQL, including search, paging past the end, and an attribute with two
  lookups.
- **E2E** — open the popup from the grid, search, page, and both empty states.
- **Fixtures are built in code, not committed.** `.gitignore:26` ignores
  `*.xlsx`, so the real workbooks cannot be test data. Fixtures are small
  workbooks written with `openpyxl` carrying one row of each shape that
  matters — a component-scoped lookup, a pod-wide setup, a two-lookup
  attribute, a conflicting type, a blank type.
