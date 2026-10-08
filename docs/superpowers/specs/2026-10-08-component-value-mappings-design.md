# Legacy values mapped to what Oracle takes

- **Status:** Design approved in conversation (2026-10-08); built in the same
  pass at the author's instruction, so no separate implementation plan
- **Roadmap:** `docs/PRODUCTION_PLAN.md` §2 (Journey), step 4 of the nine-step
  component journey
- **Migration:** `a0020_pod_transformations`, additive per §9

## Goal

Step 4 becomes four sub-steps: download a template of the values a component
actually holds, fill in what each should become, upload it, and transform.

Today step 4 reshapes a sheet into the component's attributes, fills source
keys from their templates, and formats each value for its type. What it
cannot do is change a value. A customer's extract says `HIRE_OLD` where
Oracle wants `HIRE`, and writes `15/01/2024` where a DATE attribute needs a
date it can read — the step reports the second as "3 values in StartDate
could not be read as a date" and loads the first unchanged into a .dat that
fails on the pod.

`PodTransformationFile` has described the answer since it shipped — "the
mapping file a pod loads transformations from (stored as uploaded)" — and
nothing has ever opened it. `routers/pods.py` uploads, downloads and deletes
the bytes; no code reads them. This gives that file a parser, a place for
what it says, and a point in the pipeline where it is applied.

## Decisions

| Question | Decision |
| --- | --- |
| What the template holds | One row per distinct value an attribute actually holds, not one row per attribute. The customer's own values are what need mapping, and a sheet that lists them is filled in rather than inventoried by hand. |
| Where the template's values come from | The stored workbook sheet, not `customer_data_rows`. A transform overwrites the landed raw values with mapped ones (`customer_data.write_mapped`), so the table stops being a record of what the customer wrote; the uploaded file never does, and `run_transform` already falls back to reading it. |
| Prefilling | `Transformed Value` carries any mapping the pod already holds. Downloading again returns the work already done plus whatever new values have appeared, instead of a blank sheet to redo. |
| A cap | 5000 rows per attribute. One lookup in a real instance holds 40 629 distinct values; an attribute with more than a few thousand is not one anybody maps by hand, and a sheet that large helps no one. A truncated attribute says so in the sheet. |
| Where the mappings live | On the pod, which is what `PodTransformationFile` always claimed. One file serves every workspace on that pod. |
| What an upload replaces | The mappings of every business object and component named in the file, and nothing else. Every row carries its business object, component and attribute, so a file is self-describing about what it covers, and each component's step 4 stands alone without a master spreadsheet. |
| A value left unmapped | Loaded unchanged. A blank `Transformed Value` means "nothing to say about this value", not "blank it": a half-filled sheet must not destroy data. The author chose this over also reporting the gaps in the step's notes. |
| Matching | Exact, on the cell's text with surrounding spaces trimmed. Not case-folded: HDL codes are case-sensitive, and `hire` is not `HIRE`. |
| Where mapping applies | To the raw cell, before `transform.format_value`. A mapping is what the value should have been, so the type formatting that follows must see the corrected text — mapping `15/01/2024` to `2024-01-15` is only useful if the DATE formatting then reads it. |
| The file itself | Still stored on `PodTransformationFile`, so the Pods page keeps showing and downloading what was loaded. The new table is its parsed form, not its replacement. |

## The table

`a0020_pod_transformations`.

| Column | Type | Why |
| --- | --- | --- |
| `pod_id` | FK → `pods`, CASCADE, PK | mappings die with the pod |
| `bo_name` | varchar(120), PK | as the template's column spells it |
| `component_name` | varchar(120), PK | what an upload replaces by |
| `attribute_name` | varchar(120), PK | |
| `legacy_value` | varchar(240), PK | the customer's text, trimmed |
| `transformed_value` | varchar(240) | what it becomes; never blank, because a blank row is not stored |
| `uploaded_by` | varchar(120) | |
| `uploaded_at` | timestamptz | |

Indexed on `(pod_id, component_name, attribute_name)`, which is how a
transform reads them, and on `(pod_id, bo_name, component_name)`, which is
how an upload replaces them. Both are declared on the model as well as in the
migration: `alembic check` compares the two and fails the build otherwise.

## The template

`GET /api/workspaces/{id}/components/{component_id}/transformation-template`
returns an .xlsx, one sheet named `Transformations`:

```
BO Name | Component | Attribute  | Legacy Value | Transformed Value
Worker  | Worker    | ActionCode | HIRE_OLD     | HIRE
Worker  | Worker    | ActionCode | TERM_OLD     |
Worker  | Worker    | StartDate  | 15/01/2024   |
```

One row per distinct non-blank value, for every attribute this workspace
loads that has a column in the sheet, ordered by attribute and then by value.
An attribute past the cap contributes its first 5000 values and a note row
saying how many were left out.

With no workbook uploaded the endpoint answers 409, the same as a transform
does: there are no values to map yet.

## The upload

`PUT /api/workspaces/{id}/components/{component_id}/transformation-file`
takes the filled sheet.

Headers are matched ignoring case, spaces and underscores, as
`reports.shape` matches a report's. All five must be present or the upload is
refused with which ones are missing — a file whose columns do not line up
would otherwise be read as a sheet full of blanks.

For each `(bo_name, component_name)` the file names, its existing mappings
are deleted and its rows with a non-blank `Transformed Value` inserted. Rows
with a blank one are counted and skipped. The bytes replace
`PodTransformationFile` for the pod.

The response says what happened: the components covered, how many mappings
were stored, and how many rows were skipped for having nothing to map to.

## Applying them

`transform.transform` takes a mapping, `{(attribute, legacy text):
transformed text}`, and applies it where it reads each cell:

```python
value = raw[position] if position < len(raw) else None
mapped = mapping.get((header, _trimmed(value)))
text, ok = format_value(mapped if mapped is not None else value, types.get(header, "VARCHAR"))
```

Before `format_value`, so a mapped date is then formatted as a date. The
parameter defaults to empty, so every other caller — `routers/runs`,
`services/dat` — is unaffected.

`run_transform` loads the pod's mappings for this component through the
workspace, and passes them. A workspace whose pod has none transforms exactly
as it does today.

## The sub-stepper

Step 4's panel becomes four items, each showing its own state:

1. **Download the template** — enabled once a workbook with this component's
   sheet is uploaded; shows how many values it will list.
2. **Upload the filled file** — shows the file name, when it was loaded and
   how many mappings this component has.
3. **Transform** — the existing action, now saying how many values were
   mapped as well as how many rows were transformed.
4. **Download transformed Excel** — the existing download.

Sub-steps 1 and 2 are optional: a component whose values need no mapping goes
straight to 3, which is what the step does today.

## Errors and edges

- **No workbook yet** — the template endpoint answers 409, like transform.
- **A file naming a component that is not in the catalog** — those rows are
  skipped and counted, not refused: a master sheet covering components this
  workspace does not load is a reasonable thing to upload.
- **A legacy value longer than its column** — the text is cut to 240
  characters, as `pod_attributes` does, rather than failing the upload.
- **The same legacy value twice in one file** — the last row wins, and the
  duplicate is counted in the response so a conflicting sheet is visible.
- **A mapping for an attribute with no column in the sheet** — stored, and
  simply never read; the sheet may gain the column later.
- **Deleting the pod's file** on the Pods page leaves the mappings standing.
  They are what the transform reads; the file is only the last thing loaded.

## Testing

- **Unit** — the parser: header matching, a missing column, blank targets
  skipped, duplicates, over-long values, merge replacing only the components
  named.
- **Unit** — the template: distinct values only, blanks excluded, existing
  mappings prefilled, ordering, the cap and its note.
- **Unit** — `transform.transform` with a mapping: applied before formatting,
  using the case this came from — a `15/01/2024` mapped to `2024-01-15` and
  then read as a DATE, where today it is reported unreadable. Unmapped values
  pass through untouched.
- **API** — template download, upload and merge-by-component, 409 with no
  workbook, and a transform that reports the mappings it used.
- **E2E** — the four sub-steps in order, and that a component with no
  mappings still transforms.
