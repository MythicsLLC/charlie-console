# Per-workspace staging tables — the table validations run against

- **Status:** Approved in conversation, section by section (2026-10-13); built
  the same day, with the grant posture corrected during review (see *The
  reads*)
- **Roadmap:** `docs/PRODUCTION_PLAN.md` §5.3 (rules and validation); steps 4,
  8 and 9 of the nine-step component journey
- **Migration:** `a0023_workspace_attributes`, additive per §9
- **Supersedes:** the "no runtime DDL" decision in
  `2026-10-05-customer-data-table-design.md` (see *What this changes*)

## Goal

Each workspace's transformed rows live in a real table of their own, with the
component's own attribute names as its columns, created and widened as that
workspace's shape demands. Validation, the rule sandbox, the Review preview
and the business-object `.dat` all read that one table.

Four things are wrong today, and each is a consequence of the staged rows
having no durable home:

1. **Two sources of truth.** `routers/runs.py:152` reads the mapped rows from
   `customer_data_rows`, then falls back to re-parsing the transformed `.xlsx`
   when a row-count comparison says the set looks short. `routers/dat.py:73`
   and `routers/journey.py:657,670` — the Review preview and the file pushed
   to Oracle — read the `.xlsx` and nothing else. The console validates one
   representation and ships another.
2. **Rules are written against a table that does not exist.**
   `rule_schema.staging_table()` derives `stg_<component>` by calling
   `snake()` over the attribute list every time it is asked, and
   `sandbox._run_schema` materializes it per run. The DDL shown to a rule
   author, and to the AI assistant, is a description of an intention.
3. **Every run copies every row.** `workbook.MAX_ROWS` is 200 000. Each
   Validate click inserts the whole set into a throwaway `run_<epoch>_<hex>`
   schema and drops it afterwards.
4. **A pod's extra columns have nowhere to go.** The attribute *set* comes
   only from the catalog (`effective_attributes`, `routers/journey.py:121`);
   the pod merely annotates those attributes by name. A descriptive flexfield
   segment in ACME's pod that the golden template does not carry has no
   attribute row, no column, and no way for a rule to see it — and it cannot
   be added to `component_attributes`, which every workspace shares.

## What this changes

`2026-10-05-customer-data-table-design.md` chose one shared table and
recorded why: per-component physical tables "would be this repository's first
runtime DDL, and `a0014`'s own header records the preference for logic fixed
in the migration file."

That reasoning holds for a shape the catalog decides, and it does not hold
here. **The golden template is the default shape; a workspace's pod may widen
it.** A column that exists for one workspace and not another cannot be
declared in a migration, because the migration does not know the pods. The
per-run copy cost compounds it. So runtime DDL arrives deliberately, confined
to one module, over tables Alembic does not own — and the sweep and
drop-on-delete obligations that come with it are part of this design, not an
afterthought.

The raw landing stage is untouched. It is positional (the customer's seventh
column is `attribute7`) and has no schema to name, so `customer_data_rows`
keeps it and `services/banks.py` stays.

## Decisions

| Question | Decision |
| --- | --- |
| Granularity | One table per workspace per component, in a schema per workspace: `ws_<workspace_id>.stg_<component>`. Created lazily on first transform, so the table count follows what is actually used. |
| Who owns the shape | A registry, `workspace_attributes`. It is the only thing that may create a column, and the only source `rule_schema` reads names from. |
| Column names | `snake(name)`, truncated to fit PostgreSQL's 63-byte identifier limit with room for a suffix, then `_2`, `_3` on collision within the slice. Assigned once at insert, stored, never recomputed. |
| Name collisions | Resolved to a second column, never dropped. This replaces `rule_schema.staging_table()`'s `# two attributes that snake to the same name: keep the first`, which loses an attribute silently. |
| Schema changes | Append-only. Never drop, never rename, never retype a column. An excluded attribute keeps its column, stops being written and stops appearing in the rendered DDL. A type change retires its registry row and allocates a fresh column, so rows written by an earlier build still read correctly — the promise `ComponentAttribute.column_name` already makes. |
| What the analyst sees | `stg_person_name`, never a workspace or component id. The id lives only in the schema name. |
| What the admin sees | The storage identity, in the Workspaces list. |
| Population | Atomic replace: ensure the table, delete the component's rows, insert the typed set, stamp the counters — one transaction. |
| An incomplete set | A run refuses rather than reporting a short record count. |
| Sandbox reads | Through a view in the run's own schema, owned by the application, so the sandbox role is granted nothing on any workspace schema. A view is not a copy: no customer rows are moved per run. |
| Reference tables | Unchanged: still staged into the per-run schema from `pod_reference_data`. They are pod-derived and comparatively small. |
| SQLite | Keeps copying rows into the in-memory sandbox, as today. It has no `search_path`, and `services/sandbox.py` already states it is "a stand-in for convenience, not a security boundary". |
| Flexfield intake | This spec wires the pod-report source. Workbook extras and the per-pod golden template follow in a second spec, through the same `ensure_attributes()`. |

## The registry

`workspace_attributes` — one row per attribute per workspace per component.

| Column | Type | Why |
| --- | --- | --- |
| `id` | integer pk | |
| `workspace_id` | FK `workspaces.id` cascade | the slice |
| `component_id` | FK `catalog_components.id` cascade | the slice |
| `attribute_id` | FK `component_attributes.id` cascade, **nullable** | the catalog attribute this is. `NULL` means workspace-only: a column this pod brings and the golden copy does not have. |
| `name` | varchar(120) | the HDL attribute name, as the loader spells it |
| `column_name` | varchar(63) | the physical column. Assigned once, never reused. |
| `data_type` | varchar(20) | a key of `services/banks.BANKS`, so `models/customer_data.BUILDERS` maps it to the SQL type the rendered DDL promises |
| `source` | varchar(10) | `catalog`, `pod`, `workbook` or `template` — why this column exists |
| `position` | integer | order in the table and in the `.dat` |
| `retired_at` | timestamptz null | set when a type change supersedes this row; its column stays, unread |

Unique on `(workspace_id, component_id, column_name)` over every row, retired
ones included, because the column itself stays in the table - that constraint
is what makes a collision a resolvable name instead of a disappearance. The
uniqueness on `name` is a **partial** unique index, `WHERE retired_at IS
NULL`: a retired row keeps the attribute's name, so a plain constraint would
have made a retired row block its own replacement and the retire-on-retype
path could never have run. PostgreSQL and SQLite both support the partial
index, so one declaration covers production and the test harness.

### How the shape is resolved

1. `ComponentAttribute` for the component — the golden template's shape, the
   baseline.
2. `AttributeOverride` on top — the workspace's `required` / `key` /
   `included`.
3. The pod's annotations as today: lookups, helper text, and the reported type
   shown *beside* the load shape. `effective_attributes`' existing promise —
   that a report never moves `data_type`, `required`, `key` or `included` —
   stands unchanged.
4. Workspace-only additions, appended after, in `position` order.

`ensure_attributes(db, workspace_id, component)` is the single entry point
that inserts rows for (4). Three intake sources are planned and they all call
it; nothing else may create a column.

### Naming is a function with no discretion

`column_for(name, taken)` lowercases through `snake()`, then appends the first
free `_2`, `_3`… against `taken`, truncating the base so that the chosen
suffix still leaves the whole name within 63 bytes. Customer text becomes an
identifier here and nowhere else.

`rule_schema.staging_table()` stops calling `snake()` and reads `column_name`,
`data_type` and `position` out of the registry's live rows instead. That is
the whole of "rules read the real table": the DDL rendered for the author and
for the AI assistant, and the DDL executed against the database, are rendered
from the same rows.

## The tables

`WorkspaceComponent` (`models/core.py:179`) currently holds nothing but its
two keys. It gains four columns and becomes the owner of the table's identity
and population state:

| Column | Why |
| --- | --- |
| `table_name` | sticky, assigned on first materialization |
| `staged_rows` | how many records the last write put there |
| `staged_at` | when; `NULL` means nothing is staged |
| `staged_load_id` | names that load, as `line_number`/`load_id` do in the rendered DDL |
| `staged_columns` | the columns the last write filled, in order. The .dat and the Review preview read the rows back through this, so they hold what was staged rather than every column the table has ever had |
| `staged_unreadable`, `staged_unreadable_sample` | how many cells would not convert, and up to 50 of them. Counted in the pass that wrote the rows, so the built-in "dates and numbers are readable" check costs a run nothing and cannot disagree with what was staged |

A new module, `charlie/services/staging.py`, holds every statement that
touches these tables:

- `ensure_schema(workspace_id)` — `CREATE SCHEMA IF NOT EXISTS "ws_<id>"`.
- `ensure_table(workspace_id, component)` — creates the table with the
  bookkeeping columns (`line_number`, `load_id`, `record_no`,
  `unreadable jsonb`) and one column per live registry row; then diffs
  `information_schema.columns` against the registry and `ADD COLUMN`s what is
  missing. Grants `USAGE` on the schema and `SELECT` on the table to
  `charlie_sandbox`. Idempotent.
- `write(workspace_id, component, result)` — the atomic replace below.
- `read(workspace_id, component)` — `(headers, rows)` as HDL text.
- `drop_schema(workspace_id)` — `DROP SCHEMA ... CASCADE`.
- `drop_orphan_schemas(engine)` — schemas whose workspace is gone.

`quote()` is the only thing that builds an identifier. It validates
`^[a-z_][a-z0-9_]{0,62}$` and raises otherwise. Names reach it only from the
registry.

### Population

`staging.write()` runs in one transaction: `ensure_table`, delete this
component's rows, insert the typed set in chunks, stamp `staged_rows` /
`staged_at` / `staged_load_id`. Either the whole set replaces the previous one
or nothing changes.

Typing reuses `customer_data._as_type` and keeps the per-row `unreadable`
jsonb — `{column_name: the text that would not convert}` — so "Dates and
numbers are readable" still reports what the customer wrote rather than a NULL
that reads as a clean empty cell.

This retires the bug recorded in `customer_data.write_mapped`'s docstring: a
worker landing rows while the transform endpoint wrote them left the mapped
set short by a different number each time, and one CI run reported 2 of 6
records where its retry reported 4. With an atomic replace there is no
interleaving to detect, so **`routers/runs.py`'s row-count heuristic and its
`.xlsx` fallback are both deleted.**

In their place, a cheap assertion before a run stages anything: `staged_at` is
set and `staged_rows` equals the table's `COUNT(*)`. If they disagree the run
does not start — *"This component's rows are incomplete — run the transform
again."* A visible stop instead of a silently wrong record count.

The insert stays in the request, where `write_mapped` does it today. At
`MAX_ROWS` that is the same exposure as now; moving it to the worker is a
separate change and is not smuggled in here.

### Lifecycle obligations

Alembic does not own these schemas, so two things are explicit:
`routers/workspaces.py:208` calls `staging.drop_schema()` when a workspace is
deleted, and `maintenance.py` calls `drop_orphan_schemas()` beside the
existing `sandbox.drop_stale_schemas()`, so a crashed delete cannot leave
customer rows behind.

## The reads

### The sandbox stops copying

`_run_schema` still builds `run_<epoch>_<hex>`, but only for the reference
tables (`ref_*`, `hcm_*`, `rpt_*`). Customer rows are read in place:

```sql
SET LOCAL search_path = "run_1760000000_a1b2c3d4", "ws_7"
```

Rule SQL keeps naming `stg_person_name` unqualified, so one stored rule runs
in every workspace and resolves to that workspace's own table. Nothing
shadows: reference tables are `ref_`/`hcm_`/`rpt_`, staging is `stg_`.

**Isolation: a view the run owns, and no grant at all.** The run creates
`CREATE VIEW run_<epoch>.stg_person_name AS SELECT <the DDL's columns> FROM
ws_7.stg_person_name`, owned by the application's role. A PostgreSQL view
checks privileges as its owner, so `charlie_sandbox` reads it while holding
**nothing** on `ws_7` - no `USAGE`, no `SELECT` - and the search path stays the
run's own schema.

A view is not a copy: the planner reads through to the base table, so no rows
are moved. Naming the columns rather than `*` also means a rule sees exactly
the columns its DDL declares, so a column left behind by an attribute the
workspace stopped loading is not exposed at all.

*Rejected: a standing grant to the sandbox role on every workspace schema.*
It was the first design, and it was wrong. It made workspace-to-workspace
isolation rest on `rule_schema.verify()` refusing a schema-qualified table
name - and `query_to_xml`, `schema_to_xml_and_xmlschema` and the rest of that
family take a query or a schema as **text**, so a check on the table names in
the parse tree never sees what they read. They are denylisted in `sql_check`,
but a denylist is not a boundary: the list was missing six of the family when
this was written. With the view there is no grant to abuse, so what the parser
did or did not notice stops mattering, and `services/sandbox.py` keeps its
promise that the layer does not rely on `sql_check`.

*Also rejected: grant per run, revoke in `finally`.* Role grants are per
object and global, so two concurrent runs in one workspace would have the
first to finish revoke the second mid-query.

### The `.dat` and Review read the table

`routers/dat.py:73` and `routers/journey.py:657,670` swap
`tx.rows_from_xlsx(...)` for `staging.read(...)`, which returns the same
`(headers, rows)` shape, so `dat.Part` and `transform.dat_lines` do not
change. `staging.read()`'s body is `customer_data.mapped_rows`' body moved
over: `transform.format_value()` per cell, with the `unreadable` text winning
where there is one.

The transformed `.xlsx` stays as the analyst's download and stops being a data
source. `dat_files.stale_components` keys on `staged_at` instead of
`transformed_at`.

### Where identifiers are visible

Inside a workspace, nowhere. Authored rules, the rendered DDL, the Attributes
grid, the Review preview and sandbox error text all say `stg_person_name`.
`sandbox._pg_message` already strips the run schema out of PostgreSQL errors;
the same strip covers `ws_<id>.`.

Admins see the storage identity in the Workspaces list, as an admin-only tail
on the existing `div.row-meta` — no new column and no CSS, so
`apps/web/src/app/mockupParity.test.ts` is untouched:

```text
ACME Corporation · UAT · 7 components · 5 rules · ws_7 · 4 tables · 12,480 rows
```

`WorkspacesPage.tsx` already holds the `admin` flag (line 24) and branches on
it for the page title and the row actions; the meta line is lines 61-63, and
this is one more conditional segment.

## Flexfields

The three intake routes agreed, and their cost:

| Source | What it needs | This spec |
| --- | --- | --- |
| Pod reports | `pod_attribute_metadata` already holds name, required and data type per component per pod. Any attribute it reports that the catalog lacks becomes a `source='pod'` registry row. | **In** |
| Customer workbook | Detect sheet columns matching no known attribute, and decide a type for a column nobody declared. | Second spec |
| Golden template per pod | `ComponentTemplate` is keyed by `component_id` alone (`models/journey.py:56`) — one template globally. Per-pod re-keys that table and touches the HDL Library UI. | Second spec |

Both deferred routes plug into `ensure_attributes()` without redesign.

## Cutover

One migration, `a0023_workspace_attributes`, creates `workspace_attributes`,
adds the four `WorkspaceComponent` columns, and backfills the registry from
`component_attributes × workspace_components` in position order. It does no
per-workspace DDL: a migration does not know how to iterate pods' shapes, and
should not try.

`charlie.migrate` gains an idempotent, re-runnable backfill step. For each
slice holding `stage='mapped'` rows it materializes the table via
`staging.write()` from the banks, then deletes that slice's mapped rows in the
same transaction. Raw rows stay — the transform still reads them. Analysts
redo nothing. Anything the backfill could not do lands on the completeness
refusal: *run the transform again*.

## Testing

CI runs the Python suite against PostgreSQL 18 (`ci.yml:21-36`), so schemas,
grants and `search_path` are covered where they exist; SQLite remains the
local convenience path.

- **Naming:** collision resolves to `_2`; a 70-character attribute truncates
  and still fits 63 bytes; a name is stable across repeated `ensure` calls; a
  type change retires the old row and allocates a new column.
- **`ensure_table`:** creates; widens by `ADD COLUMN`; never drops, renames or
  retypes; idempotent on a second call.
- **The invariant, asserted:** every column the rendered DDL declares exists
  in the real table, with the type it claims. A subset and not an equality,
  deliberately: a column is never dropped, so an attribute the workspace has
  stopped loading leaves its column behind. What must never happen is a rule
  naming a column that is not there. At the surface a rule actually reads -
  the run's view, which names the DDL's columns - the two are equal.
- **Isolation, asserted:** the sandbox role has neither `USAGE` on a
  workspace's schema nor `SELECT` on its table, and connecting as that role to
  run `SELECT * FROM ws_<id>.stg_x` - and the same through `query_to_xml`,
  which no table-name check can see - is refused for want of privilege.
- **Equivalence before removal:** the `.dat` built from the table is identical
  to the `.dat` built from the `.xlsx` for the same transform. Proven first,
  then the `.xlsx` path is deleted.
- **The old bug, ported:** the two regression tests at
  `tests/test_customer_data.py:739` and `:772`
  (`test_a_transform_before_landing_still_writes_every_mapped_row`,
  `test_a_transform_racing_a_half_landed_tab_writes_every_mapped_row`) become
  tests that an atomic write cannot leave a short set, and that a count
  mismatch makes the run *refuse* instead of reporting a short record count.
- **Atomicity:** a write that fails mid-insert leaves the previous staged set
  and `staged_at` untouched.
- **Isolation:** a rule naming `ws_<other>.stg_x` is refused at run time, not
  only at save time.
- **Lifecycle:** deleting a workspace drops its schema; an orphan schema is
  swept by `drop_orphan_schemas`.

## Out of scope

- Moving the insert to the worker.
- Durable per-pod reference tables. Reference data still stages per run, and
  can follow this pattern later.
- The raw landing stage, `customer_data_rows` and `services/banks.py`, which
  all stay.
- The workbook-extras and per-pod-golden-template intake routes.
