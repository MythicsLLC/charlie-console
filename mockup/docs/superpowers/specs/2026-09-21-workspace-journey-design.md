# Workspace guided journey — design

Status: approved in chat 2026-09-21 (scope, strictness, layout). Client-side only.

## Goal

Replace the four free-form workspace tabs (Attributes, Rules, Payload, Runs) with
one guided journey per component: a horizontal stepper, one focused step panel,
and a Back / Next footer. The tool should always say what is done, what is next,
and what is blocking.

Decisions already made with the user:

| Question | Decision |
|---|---|
| Reach | Inside a workspace, per component (not the whole tool). |
| Strictness | Guided, not locked. Any step can be opened. Only Validate is blocked, and only until its required steps are done. |
| Layout | Horizontal stepper above one step panel, sticky footer. |

## Non-goals

- No server changes. Journey state is client-side and resets on reload, exactly
  like the existing HDL walkthrough (`hdl.js`).
- No change to the tree's right-click menu, bulk Excel upload, .dat upload, the
  create-workspace wizard, or the Upload to Cloud page.
- The pending "queue jobs with unique names" change to Upload to Cloud is a
  separate piece of work and is not part of this.

## Steps

Eight steps, in journey order. `required` means Validate is blocked without it.

| # | id | Label | Done when | Notes |
|---|---|---|---|---|
| 1 | `keys` | Source keys | `sourceKeyValues.length > 0` | required. Opens the existing Source Keys editor. |
| 2 | `attributes` | Attributes | `attributesReviewed` | Existing attribute table (required / key / include, lookup, transform). "Looks right" button sets the flag. |
| 3 | `rules` | Rules | at least one active applied rule | optional until one is attached. |
| 4 | `excel` | Customer Excel | `excelTransformed` | required. Existing Excel strip + Transform action. |
| 5 | `oracle` | Oracle data | `oracleFetched` | optional. Component other than `Assignment` is `skipped` ("Not needed for X"). |
| 6 | `validate` | Validate | `validated` | Blocked until every required step is done. Includes the server "Run rules" run and a link to Past runs. |
| 7 | `review` | Review .dat | `datReviewed` | Existing payload code block, Download .dat, and a "Looks good" button. |
| 8 | `cloud` | Send to cloud | `isBoQueued(boKey(...))` | Queues the business object, links to Upload to Cloud. |

A step's status is one of `done`, `todo`, `optional`, `skipped`. Status is
derived from real state on every render; it is never a stored "current step".
`skipped` counts as done for progress.

Seeded components that are already validated (see `cloudUpload.js`) are simply
`validate = done`; they do not need the earlier steps to be done.

### Which step is showing

`hdlFor(component).step` (already exists) is the step being viewed, 1 to 8. It
is separate from status. The first time a component is opened it is set to the
first `todo` step (`stepInit` flag), so a new component opens on Source keys and
a nearly finished one opens where the work is. After that the user moves freely.

### Next step

`nextTodo` is the first step whose status is `todo`. When there is none, the
journey is complete. The stepper marks `nextTodo` with a subtle ring so it is
findable even while viewing another step.

## Blocked Validate

`validateBlockers(...)` returns the required steps that are not done, each with
a reason string, for example:

- Source keys: map at least one attribute.
- Customer Excel: transform the customer Excel (mandatory).

The Validate panel shows them as a list with "Go to step" links and disables the
Validate button. The `validateData` action re-checks the same function so the
guard is not only visual.

## Layout

```
detail pane
+------------------------------------------------------------+
| PersonName                              [Past runs][Run v] |
| Core HR > Worker                                           |
| (1)--(2)--(3)--(4)--(5)--(6)--(7)--(8)                     |
| Keys Attrs Rules Excel Oracle Validate .dat Cloud          |
+------------------------------------------------------------+
| Step title                                     [Done]      |
| why this step matters, one line                            |
|                                                            |
|   step content (scrolls)                                   |
|                                                            |
+------------------------------------------------------------+
| <- Back                          Next: Customer Excel ->   |
+------------------------------------------------------------+
```

- Stepper circles are real `<button>`s (keyboard reachable, visible focus).
  States: done (check), viewing (filled), next-to-do (ring), optional (dashed),
  skipped (muted).
- Under 720px the circles collapse to a compact "Step 3 of 8 · Rules" line with a
  progress bar.
- Next is the primary button when the viewed step is `done` or `skipped`;
  otherwise it is the secondary style. It never disables. On step 8 the footer
  shows "Open Upload to Cloud" instead of Next.
- "Run validation" stays in the header and keeps its current behaviour (server
  run, then the run detail modal). Its old `store.tab = "runs"` line is removed.
- "Past runs" opens the existing runs table in a modal. (The app has no drawer
  component, so a modal is used.)

## Progress in the tree

Each component row gets a small progress ring (conic gradient, `currentColor`, so
it reads on the active row too) with a tooltip "5 of 8 steps done". Computed by
the same status function as the stepper.

## Roles

- Administrators can do everything.
- Analysts cannot change attributes or attach rules (unchanged, enforced by the
  server and by the existing locked switches). Their Rules step shows
  "An administrator attaches rules" and is optional, so it never blocks them.
  They can still confirm attributes are reviewed, since that is a checkpoint and
  not an edit.

## File structure

New, under `web/js/views/journey/`:

| File | Responsibility |
|---|---|
| `status.js` | Pure logic: `STEPS`, `stepStatus`, `validateBlockers`, `progress`, `nextTodo`, `firstTodoIndex`. No DOM. Unit-tested with `node --test`. |
| `journey.js` | Renders stepper, panel chrome (title, why, status pill), footer, and compact mobile line. Picks the step renderer. |
| `attributes.js` | Attribute table, lookup/transform cells, switches, paging (moved from `workspaceDetail.js`). |
| `steps.js` | Renderers for keys, rules, excel, oracle, validate, review, cloud. Small, one function each. |

Changed:

- `web/js/hdl.js`: state gains `attributesReviewed`, `datReviewed`, `stepInit`.
- `web/js/views/workspaceDetail.js`: renders the journey instead of the tab bar;
  drops `TABS`, `tabContent`, `setTab`, `setHdlStep`, `prevHdlStep`,
  `nextHdlStep`; adds `goStep`, `prevStep`, `nextStep`, `confirmAttrs`,
  `confirmDat`, `queueBo`, `pastRuns`; guards `validateData`; tree rows get the
  progress ring. Existing actions that still apply (Source Keys editor, Excel,
  Oracle fetch, add/detach rules, inspect lookup/transform, uploads) are kept.
- `web/css/components.css`: `.jr-*` styles. The old `.hdl-steps` styles are
  removed once nothing references them.
- `web/js/store.js`: `tab` is no longer used and is removed.

## Error handling

Nothing here calls the server except existing actions, which keep their own
error handling. Derived state cannot get out of sync: if a rule is removed the
Rules step returns to `optional` on the next render.

## Testing

1. Unit: `status.js` with a stub store: fresh component (all `todo`/`optional`),
   partially done, fully done, non-Assignment oracle `skipped`, blockers list,
   `firstTodoIndex`, progress count.
2. Browser (Playwright), as admin and as analyst: first-open lands on step 1;
   jump between steps; blocked Validate shows the list and the button is
   disabled, and the action refuses; complete keys and Excel and Validate
   unlocks; Review and Cloud steps update the stepper and the tree ring; Past
   runs modal; compact layout at 420px; dark mode; no console errors.
3. Regression: bulk Excel upload, right-click menu, Source Keys editor, Add
   rules, and the Upload to Cloud page still work.
