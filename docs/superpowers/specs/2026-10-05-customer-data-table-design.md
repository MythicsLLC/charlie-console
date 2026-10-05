# Customer data in the database — a generic attribute-bank table

- **Status:** Approved under the standing instruction to proceed (2026-10-05)
- **Roadmap:** `docs/PRODUCTION_PLAN.md` §2 (Journey), steps 1, 4 and 8 of the
  nine-step component journey
- **Migration:** `a0017_customer_data_rows`, additive per §9

## Goal

A component's customer records live in the database, in real typed columns,
from the moment the Customer Data workbook is uploaded.

Today they do not. `CustomerWorkbook` stores "shapes only, never cell values"
— the workbook sits in file storage, and the rows exist only for the length of
a validation run, staged into a throwaway `run_<epoch>_<hex>` schema by
`services/sandbox.py` and dropped when the run ends. So nothing can query a
customer's data between runs, every run re-parses the .xlsx, and a corrected
transform means reading the file again.

One workbook covers a business object with a tab per component. Each tab's
rows land in a shared physical table whose columns are generic attribute
banks, one bank per datatype Oracle Fusion Cloud uses, and each component
addresses its own slice under the logical name it already has.

## Decisions

| Question | Decision |
| --- | --- |
| Column layout | Typed attribute banks, as Oracle's own descriptive flexfields and interface tables are shaped: `attribute1..500` varchar, `attribute_number1..50`, `attribute_date1..50`, and so on. A NUMBER attribute lands in a numeric column, not in text. |
| Scope | One physical table, `customer_data_rows`, defined by the migration. Not one physical table per component: that would be this repository's first runtime DDL, and `a0014`'s own header records the preference for logic fixed in the migration file. |
| Component table | The logical per-component name already exists. `rule_schema.staging_table()` builds `stg_<component>` with the component's real attribute names and types, and the sandbox materializes it per run. No second naming scheme is added. |
| Fill point | Step 1. Each tab's rows land raw — the customer's own columns, as text — so the data is queryable before any mapping decision is made. |
| Raw vs mapped | One generation. Step 4's transform overwrites each row's banks in place with the mapped, typed values and sets `stage='mapped'`. The first transform therefore reads the raw rows from the table; a *second* transform, run after the raw values have been overwritten, re-reads the workbook file from storage. `stage` is what tells the two apart. |
| Where landing runs | The worker, not the request. `workbook.MAX_ROWS` is 200 000 **per tab**, so a four-tab Worker workbook is up to 800 000 inserts; `a0015` recorded this for reports as work "which no request may be held open for". Claimed with `SELECT ... FOR UPDATE SKIP LOCKED` per ADR 0008. |
| Queue tables | None added. The batch fields go on `customer_workbooks`; per-tab outcomes go on `component_progress`, beside the `transformed_rows` / `transform_notes` it already holds. |
| Slot assignment | Sticky. An attribute keeps its bank slot for life, so adding an attribute later takes the next free slot instead of renumbering — rewriting 200 000 rows to renumber is worse than widening a bank in a later migration. |
| Numeric precision | Unconstrained `numeric`. Oracle `NUMBER` allows precision 38 with scale to 127; a fixed `numeric(38,10)` would silently round a conversion factor or a currency rate, and silent rounding in migration data surfaces inside Oracle months later. |
| Y/N flags | `varchar(1)`, not `boolean`. Fusion has no boolean type and HDL ships `Y`/`N`; converting to boolean means converting back for the .dat in step 9, a lossy round trip for nothing. |

## The table

`customer_data_rows` — one row per customer record per component.

| Column | Type | Why |
| --- | --- | --- |
| `id` | integer, PK | |
| `workspace_id` | FK → `workspaces`, CASCADE | rows die with the workspace |
| `component_id` | FK → `catalog_components`, CASCADE | which component's slice |
| `workbook_id` | FK → `customer_workbooks`, CASCADE | which upload produced it; a replaced workbook's rows cascade away |
| `sheet_name` | varchar(120) | which tab it came from |
| `record_no` | integer | 1-based, the row's order in the tab |
| `stage` | varchar(10) | `raw` on landing, `mapped` after transform |
| `loaded_at` | timestamptz | |

Unique on `(workspace_id, component_id, record_no)`. Indexed on
`(workspace_id, component_id)`.

### The attribute banks

One bank per Fusion Cloud datatype. All nullable, so an unused bank costs one
bit in the row's null bitmap.

| Fusion Cloud type | Typical HDL use | Bank | Postgres type | Count sized by |
| --- | --- | --- | --- | --- |
| `VARCHAR2(n)` | most attributes | `attribute1..500` | `varchar(240)` | `workbook.MAX_COLUMNS` (500) |
| `VARCHAR2(4000)` | long descriptions, comments | `attribute_text1..10` | `text` | |
| `CLOB` | attachment text, notes | `attribute_clob1..5` | `text` | |
| `NUMBER` | amounts, rates, salaries, identifiers | `attribute_number1..50` | `numeric` | |
| `DATE` | effective start and end dates | `attribute_date1..50` | `date` | |
| `TIMESTAMP` / DateTime | audit stamps, DFF DateTime | `attribute_timestamp1..20` | `timestamptz` | |
| `TIME` | DFF Time value sets | `attribute_time1..10` | `time` | |
| `VARCHAR2(1)` Y/N | flags — Fusion has no boolean | `attribute_flag1..20` | `varchar(1)` | |
| `BLOB` / `RAW` | attachment payloads | `attribute_blob1..5` | `bytea` | |

670 attribute columns, well inside PostgreSQL's 1600-column limit, written by
a loop in the migration file.

`attribute_text` and `attribute_clob` are both `text` in PostgreSQL, and are
kept as separate banks deliberately: the Fusion types they hold are not the
same, and step 9 writes a CLOB attribute into the .dat differently from a long
`VARCHAR2`. The slot an attribute holds is how its origin type is known, so
collapsing the two banks would lose that.

The varchar bank is 500 wide because that is `workbook.MAX_COLUMNS`: a tab
that passes upload validation can always land. Nothing here introduces a new
ceiling that refuses a component — the lesson `a0014` recorded when per-report
tables replaced a handful of fixed reference tables.

## How a cell finds its column

**Raw stage (step 1), positional.** Tab column *N* → `attribute{N}`, as text.
The header names are already recorded in `CustomerWorkbook.sheets[].columns`,
so `attribute7` reads back as whatever the customer called column 7. No
mapping decision is made at upload time, which is the point of landing raw.

**Mapped stage (step 4), by assigned slot.** `ComponentAttribute` gains:

```python
# The bank slot in customer_data_rows this attribute occupies: "attribute7",
# "attribute_date2". Assigned once when the attribute is created, never
# reused, so rows written by an earlier build still read correctly.
column_name: Mapped[str] = mapped_column(String(30), default="")
```

Slots are handed out per component from the bank matching the attribute's
`data_type`, in `position` order.

**Reading it back.** `rule_schema.staging_table()` already produces the named,
typed column list. Filling `sandbox.Staged.rows` becomes a `SELECT` of the
mapped rows with each `attribute*` bank aliased to its attribute's snake name,
in place of re-parsing the transformed file.

`rule_schema.TYPE_MAP` widens from three entries to the nine Fusion types.
`ComponentAttribute.data_type` keeps `String(20)` — `TIMESTAMP` fits.

## Flow

```
step 1  upload_workbook   shapes and file as today, then status='Queued'
        worker            per tab: match_sheet -> read_sheet -> insert raw rows,
                          committed per tab, so a restart resumes mid-workbook
step 4  transform         reads raw rows as a SheetData; transform() itself is
                          unchanged; UPDATEs each row's typed banks in place
                          and sets stage='mapped'
step 8  validate          SELECTs mapped rows, each bank aliased to its
                          attribute name, into sandbox.Staged — no file re-parse
step 9  review .dat       built from the same rows
```

`services/transform.transform()` is already pure: it takes a `SheetData` of
headers and rows and returns rows, knowing nothing of files or the database.
Reading from the table means building a `SheetData` from a query, and the
function does not change.

## Migration `a0017`

Additive per §9 — every new column is nullable or defaulted, and the build one
release back ignores all of it, so it still runs on this schema.

| Change | Detail |
| --- | --- |
| create `customer_data_rows` | 8 identity columns and 670 attribute banks |
| `component_attributes` + `column_name` | `String(30)`, default `""` |
| `customer_workbooks` + `status`, `next_poll_at`, `attempts`, `error` | the queue fields, shaped as `reference_loads` |
| `component_progress` + `landed_rows`, `landed_at`, `land_notes` | per-tab outcome, beside the transform fields |

`next_poll_at` is indexed: the worker's queue reads it on every pass.

Existing workbooks are left alone. Their rows were never in the database, and
re-uploading lands them; backfilling would mean re-reading every stored .xlsx
in a migration, which is not work a migration should do.

## Error handling

| Case | Behaviour |
| --- | --- |
| A tab matching no component in the workspace | Skipped, with a note. The upload still succeeds — already how this endpoint behaves. |
| Over 500 columns or 200 000 rows in a tab | Already refused by `workbook.py` at upload, before anything lands. |
| A cell that will not convert at the mapped stage | Null in the typed bank, counted into `land_notes` through the `ok` flag `transform.format_value` already returns. One bad date does not fail the load. |
| A bank exhausted (a component with 51 NUMBER attributes) | An explicit error naming the bank. Never a silently dropped attribute. |
| Worker error | Rescheduled a minute later, failed after five, per ADR 0008. |
| Re-upload | The old workbook goes `current=False` and its rows cascade on `workbook_id`; `_clear_transform` already clears the downstream state. |

## Testing

TDD, extending the existing suites.

- `test_journey.py` — raw rows land per tab; an unmatched tab is noted, not
  fatal; a slot stays sticky when an attribute is added; re-upload replaces
  rows.
- `test_runs.py` — validation reading the table produces the same checks it
  produced from the transformed file. This is the regression guard that
  matters most: it is the behaviour being swapped underneath.
- A round trip per Fusion type, all nine, including a `Y` flag staying `Y` and
  `numeric` holding a 12-decimal rate without rounding.
- Bank exhaustion raises rather than drops.
- The worker resumes a part-landed workbook without duplicating a tab.

## Plan (TDD, one commit per step, push after each)

1. `a0017` migration and the models: `CustomerDataRow`, `column_name`, the
   queue and outcome columns. Tests: the migration runs up and down; the
   banks exist with the right types.
2. Slot assignment: a service that hands an attribute its bank slot, sticky
   and per component, raising when a bank is exhausted.
3. Widen `rule_schema.TYPE_MAP` to the nine Fusion types, with the staging
   table building correctly for each.
4. Raw landing on the worker, driven off `customer_workbooks.next_poll_at`,
   committing per tab.
5. Transform writes the mapped banks in place, from raw rows rather than the
   stored file.
6. Validation reads the mapped rows into `sandbox.Staged`, with `test_runs.py`
   green against the new source.
7. The journey API reports `landed_rows` and `land_notes` so step 1 can show
   what landed.
