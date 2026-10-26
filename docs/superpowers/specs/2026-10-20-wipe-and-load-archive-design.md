# Two wipe events, Oracle's error report, and what a load keeps

- **Status:** Built 2026-10-20. The three open decisions (scope, run evidence,
  timing) were settled in conversation before any code was written; each is
  recorded under *The decisions* below.
- **Roadmap:** `docs/PRODUCTION_PLAN.md` §5.1 step 5 (fetch the error and
  success counts and the per-line messages) and §6 *Data protection*
  (retention and purge of customer workbooks)
- **Migration:** `a0028_load_archive`, additive per §9

## Goal

Two things, which turn out to be one thing.

**The customer's records leave the database on two events and no others.** The
console holds real personal data — names, numbers, dates of birth — in
`customer_data_rows`, in each workspace's `ws_<id>.stg_<component>` tables, in
the transformed `.xlsx` files, and quoted as evidence inside validation runs.
Two events mean a workspace's copy of it has stopped being the truth:

1. a Customer Data workbook is uploaded into a business object — the file it
   replaces is no longer what the customer is sending;
2. a load of a business object finishes in Oracle — the records are in the
   pod now.

Nothing else may destroy customer data, and neither event may touch
configuration: not the attribute decisions a workspace has made, and above
all not the flexfield columns it has, which are expensive to discover and
impossible to guess.

**A load keeps three files.** Once the records are gone, "what did we send,
and what came back" can only be answered by files, so a load archives the
source workbook, the `.dat` it sent, and an error report built from Oracle's
own messages about the data set.

## What was already true

The first event was already implemented, in `routers/journey.py`: uploading a
workbook cleared the landed rows, the staged rows, the transformed file and
the progress stamps for that business object's components, and it never
touched `attribute_overrides` or `workspace_attributes`. What it lacked was a
name, a second caller, and a test saying what must survive it.

Two things were not true:

- **A third event destroyed data.** Changing a component's source keys called
  `staging.invalidate`, which deleted the staged rows. The rows were not in
  question — the keys were — and the deletion existed only to stop
  `completeness` from reporting a stale set as complete.
- **The load asked Oracle nothing.** `push._poll` read the data set's counts
  and stopped. Plan §5.1 step 5 was unbuilt, and `oracle/hdl.py` read count
  fields (`ImportSuccessCount`, `LoadSuccessCount`, `LoadErrorCount`) that
  Oracle's REST reference does not document on this resource at all.

## The decisions

| Question | Decision | Why |
| --- | --- | --- |
| On a load, whose records go? | The components that went into the file | A push is per business object, so another business object is mid-journey and nothing has been loaded for it; wiping it would throw away work nobody asked to lose. Within the business object the line is the file itself: a component left out of it — unvalidated, or deliberately not in this load (a0027) — was not loaded, and a0027 promised that being left out costs it nothing. The consequence is accepted: those records stay in the database until they are loaded in their turn. |
| Validation evidence too? | Yes — the quoted records go, the run stays | `run_results.sample` keeps up to `SANDBOX_ROW_CAP` flagged rows verbatim, and `reasons` renders customer values into text. That is customer data under another name. The run row is history (who, when, verdict, counts) and history is not customer data. The cost: the failed-records workbook cannot be rebuilt for a wiped run. |
| When, on a load? | When Oracle reaches a terminal state for the data set | "At trigger" was the first reading of the requirement, but a push that fails at UCM would then have destroyed records Oracle never saw, and re-pushing would mean re-uploading the workbook. Waiting also keeps `dat_files.stale_components` meaningful while the upload is queued. PII lives a few minutes longer; that is the trade. |

## The wipe

One function, `charlie.services.wipe.records(db, workspace_id, component_ids)`,
with exactly two callers. Per component it:

- deletes the landed rows (`customer_data.clear_landing`);
- deletes the staged rows (`staging.clear`);
- deletes the transformed `.xlsx` and clears the stamps that stood on it —
  `transformed_*`, `validated_at`, `dat_reviewed_*` (`wipe.forget_transform`);
- empties `sample`, `reasons`, `flagged` and `excluded` from the run results
  of that component (`wipe.forget_evidence`).

It returns a `Wiped` count, which goes into the audit trail and onto the
load's archive.

What it does not touch, and what the tests in `tests/test_wipe.py` pin down:
`attribute_overrides`, `component_attributes`, `workspace_attributes` (the
flexfields), the staging table and every column in it, `source_keys`, attached
rules, and the run rows themselves. A wipe empties a table; it never reshapes
one.

`staging.invalidate` is gone, split in two so the difference is in the names:

- `staging.clear` deletes rows and is called only by the wipe;
- `staging.unstamp` leaves the rows and clears the stamps, which is what a
  source-key change now does.

Unstamped is as good as gone to every reader: `completeness` says the
component has not been transformed (a rule run refuses), `validated_at` is
cleared (the `.dat` refuses), and `staged_columns` is emptied, which is the
list `_text_rows` reads a row by — so `read` and `rows_at` return nothing. The
next transform replaces the rows whole.

## The error report

`GET dataLoadDataSets/{RequestId}/child/messages`, paged, in file order, up to
`hdl.MAX_MESSAGES`; each message carries the `.dat` file, the line, the
business object, the type, the text, the user key and the source-system
reference. `services/error_report.py` writes them into one sheet, errors
before warnings, and the file says so on its last line when Oracle had more
than the cap.

Oracle's other route was considered and rejected:
`action/generateFailedLinesFile` writes the failed lines back as a `.dat`, but
it is delivered to the WebCenter account `hcm$/dataloader$/export$`, it needs
*Enable Oracle WebCenter Content Access to Error Files* set on the pod, and
Oracle documents no way to fetch a file back from UCM by content id. The
console would be telling an analyst about a file nobody here can open.

The counts are now read from Oracle's documented field names
(`FileLineImportSuccessCount`, `ObjectSuccessCount`, `ObjectLoadErrorCount`,
`FileLineImportErrorCount`) with the previously-read names kept as aliases, so
a pod is never reported as having loaded nothing merely because it named the
field differently.

### Read in the console, not only in Excel (a0030)

The workbook answers "send me what came back". It does not answer "what went
wrong with record 100024", which is the question somebody has in front of the
screen - and by then the records themselves are out of the database, so there
is nothing else to look at. Downloading a spreadsheet to find out was the
whole of the answer.

So the messages are kept as rows as well (`LoadMessage`), written in the same
step from the same list, in the order Oracle returned them (it is asked for
`DatFileName,FileLine`). `hdl.data_set_messages` has already capped how many
were fetched, so nothing caps them again here: the rows and the workbook hold
exactly the same set. Each row keeps Oracle's own `MessageTypeCode` for the
reader and this server's reading of it - error, warning or info - for the
filter, because the codes differ between releases and a filter that has to
know all of them is one that quietly misses one.

`GET /api/uploads/{id}/messages?errorsOnly=&offset=&limit=` serves them a page
of 100 at a time, with the totals of the whole load rather than of the page,
so a reader paging down is not told a different story each time. Staff only,
like the archived files: a message carries the customer's own key.

The Upload to Cloud panel shows them between the steps and the archive, with
the Logs page's own All / Errors only toggle. A load that brought none back -
one Oracle was happy with, or one from before this - shows nothing rather than
an empty table, which would read as Oracle having been silent.

## The push gains a step

`UploadPhase` gains `report`, between `load` and `done`:

    ucm → submit → import → load → report → done

The verdict is no longer recorded by `_poll`. A finished status is in
`FINISHED`, `advance` stops at those, and the report step would never run — so
`_poll` moves the upload to `report` and `_finish` records the verdict
afterwards, from the counts the last poll saved.

The step cannot fail the load. A pod that will not answer is retried three
times like any other call and then given up on: the archive carries why, the
push finishes with the verdict the data set earned, and the wipe happens
anyway, because a file Oracle has finished with has been loaded.

A push that never got that far — failed at UCM, failed to submit, cancelled —
wipes nothing.

One consequence of wiping only the file's components: the workbook can still
be in the landing queue when the load finishes, because a push needs the
components *in its file* landed and not every tab. The wipe clears
`landed_workbook_id`, which is what marks a tab as still to do, so those tabs
would land straight back into the emptied tables. `customer_data.already_loaded`
points the loaded components' progress back at the workbook with zero rows and
a note saying why, so the worker treats those tabs as done — and the tabs of
the components that were not in the file still land, because those were never
loaded.

## The archive

`load_archives`, one row per upload, opened when the push is queued and
finished when the load is. The source workbook and the `.dat` are held **by
key, not by copy**: both files are already on this server's disk and nothing
deletes either, so copying them would only put a second copy of someone's
personal data on disk. The error report is the row's own file.

`GET /api/uploads/{id}/archive/{source|dat|report}` serves them to staff, and
the Upload to Cloud panel lists all three under *What this load kept*, with a
line saying when the workspace's copy of the records was cleared and that the
attribute settings and flexfields were not.

Deleting the workspace takes its uploads, their archives and their pod logs
with it, which is what offboarding a customer has to mean.

## Tests

- `tests/test_wipe.py` — the workbook event in full: the records go, every
  decision and every flexfield column stays, run evidence is emptied while
  the run stays, a source-key change keeps the rows and only unstamps them,
  and setting an attribute wipes nothing.
- `tests/test_push_engine.py` — the report step against a `FakePod` that
  serves messages a page at a time: the report and its counts, a multi-page
  report, a pod that will not answer, the wipe on a finished load, no wipe on
  a push that never reached Oracle, and the documented count fields.
- `tests/test_uploads_api.py` — the three files offered and downloadable,
  what is not offered before the load finishes, and who may not download.
