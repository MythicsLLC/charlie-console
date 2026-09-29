# Phase 4.2 — The business-object .dat

- **Status:** Approved under the standing instruction to proceed (2026-09-29); decisions below are open to change
- **Roadmap:** `docs/PRODUCTION_PLAN.md` §10 Phase 4 ("DAT generation"), §5.1 step 1
- **Part of Phase 4:** 4.1 secrets + handshake → **4.2 DAT** → 4.3 push, polling, Logs → 4.4 BIP

## Goal

On a business object's screen, **Generate HDL** bundles the workspace's
validated components into one `<BusinessObject>.dat` (e.g. `Worker.dat`),
stores it on the server with its SHA-256, and **Download HDL file** returns
exactly that file. 4.3 pushes a stored file, never a freshly rebuilt one: what
was reviewed is what loads.

## Decisions

| Question | Decision | Why |
| --- | --- | --- |
| Which components go in | Every component of the BO in the workspace whose rows are transformed **and** validated | "Bundle validated components" (§B4); an unvalidated component is left out and named |
| What blocks generating | A **mandatory** component that is not validated, or no validated component at all | Oracle rejects children whose parents are missing; mandatory marks what a load needs |
| Order in the file | Catalog tree order: parents before children, then `position` | HDL loads a file top to bottom; a child's parent must come first |
| Layout | Per component: its `METADATA` line, then `MERGE` lines; one blank line between components; UTF-8, `\n` | Same lines as today's per-component preview (`transform.dat_lines`) |
| History | Every Generate stores a new `dat_files` row; the newest is "the" file | Pushes (4.3) point at the exact file they sent |
| Staleness | The newest file is **out of date** when any included component was transformed or validated again after it was built, or lost its validation | Shown on the card; 4.3 refuses to push an out-of-date file |
| Who | Anyone who can work in the workspace (administrators, analysts who are members) | Same as Validate |

## Data

`dat_files` (local database): `id`, `workspace_id` (FK, cascade),
`business_object_id` (FK, cascade), `file_name`, `file_key`, `size`,
`sha256`, `records`, `components` (JSON: `[{id, name, rows}]`, file order),
`skipped` (JSON: `[{id, name, reason}]`), `created_by`, `created_at`.

## API

Under `/api/workspaces/{workspace_id}/business-objects/{bo_id}`:

- `POST /dat` → `DatFileOut` (201). 409 with the reason when blocked
  (`"Validate the mandatory components first: PersonName, …"`,
  `"Validate a component of Worker first"`). Audited: `generate dat` with
  file name, records, checksum.
- `GET /dat` → the newest `DatFileOut`, or `null` before the first Generate (a normal state, not a 404), with `outOfDate: bool` and
  `staleComponents: [name]`.
- `GET /dat/{file_id}/download` → the stored bytes, `text/plain; charset=utf-8`,
  `Content-Disposition: attachment; filename="Worker.dat"`, `ETag` = sha256.

`DatFileOut`: `id, fileName, size, sha256, records, components, skipped,
createdBy, createdAt, outOfDate, staleComponents`.

## Web (business-object screen)

- **Create DAT file** card: **Generate HDL** (primary) enabled when the rules
  above allow, otherwise blocked with the reason. After generating: status
  shows `Worker.dat · 3 components · 72 records · 18 KB · by user just now`,
  a short checksum, and an **Out of date** pill (with the stale components)
  when it applies. **Download HDL file** downloads the stored file.
- The **Push to cloud** card keeps its Phase 4.3 blocked reason.

## Testing

- Unit: ordering (parent before child regardless of position), blank-line
  layout, escaping carried from `dat_lines`, checksum of the stored bytes.
- API: generate → download is byte-identical and matches `sha256`; mandatory
  gate; nothing validated; unvalidated optional component skipped and named;
  re-transform makes it out of date; non-members 404; audit row.
- E2E: an analyst validates PersonName (Phase 3 helper), generates
  `Worker.dat`, sees it on the card and downloads the same checksum.
