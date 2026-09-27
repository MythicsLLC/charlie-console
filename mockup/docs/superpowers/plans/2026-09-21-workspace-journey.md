# Workspace Guided Journey Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the workspace's four free-form tabs with a guided, eight-step journey per component (stepper, focused step panel, Back/Next footer, progress rings in the tree).

**Architecture:** Step status is derived from real per-component state (`hdl.js`) by a pure module (`journey/status.js`) that is unit tested with `node --test`. Rendering is split into `journey.js` (stepper, panel chrome, footer), `attributes.js` (the attribute table, moved out of `workspaceDetail.js`) and `steps.js` (one small renderer per step). `workspaceDetail.js` keeps all actions and wires the journey in.

**Tech Stack:** Vanilla ES modules (no build step), CSS tokens in `web/css`, Python `http.server` backend (unchanged), `node --test` for the pure logic, Playwright for browser checks.

**Spec:** `docs/superpowers/specs/2026-09-21-workspace-journey-design.md`

## Global Constraints

- Client-side only. No server changes. Journey state resets on reload.
- Guided, not locked: every step can be opened at any time. Only Validate is blocked, and only until `keys` and `excel` are done.
- Eight steps in this order and with these ids: `keys`, `attributes`, `rules`, `excel`, `oracle`, `validate`, `review`, `cloud`.
- Step status is one of `done`, `todo`, `optional`, `skipped`. `skipped` counts as done for progress.
- `hdlFor(component).step` is 1-based (1 to 8) and is the step being viewed, not a status.
- Match the existing design system: IBM Plex, existing colour tokens, light and dark themes. No new colours.
- Stepper controls are real `<button>`s with visible keyboard focus. Under 720px the stepper collapses to a compact "Step N of 8" line.
- Analysts cannot change attributes or attach rules (unchanged). Their Rules step is optional so it never blocks them.
- The Upload to Cloud page and the tree's right-click menu are not changed.
- This folder is not a git repository, so there are no commit steps. Each task ends with a verification run instead.
- Project root for every path below: `C:\Users\Venkataraman TB\Downloads\Charlie Mockup\Charlie Mockup`.

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `web/js/hdl.js` | modify | Three new per-component flags. |
| `web/js/views/journey/status.js` | create | Pure status logic. |
| `tests/journey-status.test.mjs` | create | Unit tests for `status.js`. |
| `web/js/views/journey/attributes.js` | create | Attribute table (moved from `workspaceDetail.js`). |
| `web/js/views/journey/steps.js` | create | One renderer per step. |
| `web/js/views/journey/journey.js` | create | Stepper, panel chrome, footer. |
| `web/js/views/workspaceDetail.js` | modify | Render the journey; new and removed actions; tree ring. |
| `web/js/store.js` | modify | Remove unused `tab`. |
| `web/css/components.css` | modify | `.jr-*` styles; remove old `.hdl-steps` styles. |

---

### Task 1: Status logic (pure, test first)

**Files:**
- Modify: `web/js/hdl.js:9-20`
- Create: `web/js/views/journey/status.js`
- Test: `tests/journey-status.test.mjs`

**Interfaces:**
- Produces (used by every later task):
  - `STEPS: Array<{ id, short, label, title, why, required? }>`, length 8.
  - `stepStatus(id: string, facts): { state: "done"|"todo"|"optional"|"skipped", note: string }`
  - `validateBlockers(facts): Array<{ id, step: number, label, reason }>` (`step` is 1-based)
  - `progress(facts): { done: number, total: number }`
  - `firstTodoIndex(facts): number` (0-based, `-1` when none)
  - `factsFor(store, workspace, domain, bo, component): { component, activeRules, queued }`
  - `facts` shape everywhere: `{ component: string, activeRules: number, queued: boolean }`

- [ ] **Step 1: Add the three flags to `hdl.js`**

In `web/js/hdl.js`, inside the object passed to `byComponent.set(...)`, add after `datUploadedAt: null,`:

```js
      attributesReviewed: false,
      datReviewed: false,
      stepInit: false,
```

- [ ] **Step 2: Write the failing tests**

**Create `tests/journey-status.test.mjs`:**

```js
import test from "node:test";
import assert from "node:assert/strict";
import { hdlFor } from "../web/js/hdl.js";
import {
  STEPS, stepStatus, validateBlockers, progress, firstTodoIndex,
} from "../web/js/views/journey/status.js";

// hdl state is global by component name, so every test uses its own name.
const facts = (component, extra = {}) => ({ component, activeRules: 0, queued: false, ...extra });
const states = (f) => Object.fromEntries(STEPS.map((s) => [s.id, stepStatus(s.id, f).state]));

test("there are eight steps in the agreed order", () => {
  assert.deepEqual(STEPS.map((s) => s.id),
    ["keys", "attributes", "rules", "excel", "oracle", "validate", "review", "cloud"]);
});

test("a fresh component", () => {
  const f = facts("T_Fresh");
  assert.deepEqual(states(f), {
    keys: "todo", attributes: "todo", rules: "optional", excel: "todo",
    oracle: "skipped", validate: "todo", review: "todo", cloud: "todo",
  });
  assert.equal(firstTodoIndex(f), 0);
  assert.deepEqual(progress(f), { done: 1, total: 8 });
});

test("oracle is optional for Assignment and done once fetched", () => {
  const f = facts("Assignment");
  assert.equal(stepStatus("oracle", f).state, "optional");
  hdlFor("Assignment").oracleFetched = true;
  assert.equal(stepStatus("oracle", f).state, "done");
  hdlFor("Assignment").oracleFetched = false;
});

test("rules are done once an active rule is attached, with a plural note", () => {
  assert.equal(stepStatus("rules", facts("T_Rules")).state, "optional");
  const one = stepStatus("rules", facts("T_Rules", { activeRules: 1 }));
  const two = stepStatus("rules", facts("T_Rules", { activeRules: 2 }));
  assert.equal(one.state, "done");
  assert.equal(one.note, "1 active rule");
  assert.equal(two.note, "2 active rules");
});

test("validate is blocked by source keys and the Excel, and unblocks", () => {
  const f = facts("T_Block");
  assert.deepEqual(validateBlockers(f).map((b) => [b.id, b.step]), [["keys", 1], ["excel", 4]]);
  hdlFor("T_Block").sourceKeyValues.push({ key: "PersonNumber", value: "{PersonNumber}" });
  assert.deepEqual(validateBlockers(f).map((b) => b.id), ["excel"]);
  hdlFor("T_Block").excelTransformed = true;
  assert.deepEqual(validateBlockers(f), []);
});

test("an already validated component has no blockers", () => {
  hdlFor("T_Seeded").validated = true;
  assert.deepEqual(validateBlockers(facts("T_Seeded")), []);
  assert.equal(stepStatus("validate", facts("T_Seeded")).state, "done");
});

test("firstTodoIndex skips optional steps", () => {
  const s = hdlFor("T_Skip");
  s.sourceKeyValues.push({ key: "K", value: "v" });
  s.attributesReviewed = true;
  // rules is optional, so the next real task is the Excel (index 3).
  assert.equal(firstTodoIndex(facts("T_Skip")), 3);
});

test("a finished journey", () => {
  const s = hdlFor("T_Done");
  Object.assign(s, {
    sourceKeyValues: [{ key: "K", value: "v" }], attributesReviewed: true,
    excelTransformed: true, validated: true, datReviewed: true,
  });
  const f = facts("T_Done", { activeRules: 1, queued: true });
  assert.deepEqual(progress(f), { done: 8, total: 8 });
  assert.equal(firstTodoIndex(f), -1);
});
```

- [ ] **Step 3: Run the tests and confirm they fail**

Run: `node --test tests/`
Expected: FAIL. The import of `../web/js/views/journey/status.js` cannot be resolved (`ERR_MODULE_NOT_FOUND`).

- [ ] **Step 4: Implement `status.js`**

**Create `web/js/views/journey/status.js`:**

```js
// What has been done, what is next, and what blocks Validate, for one
// component's journey. Pure: it reads the per-component HDL state plus a few
// facts the caller gathers, and touches no DOM, so it can be unit tested.

import { hdlFor, isBoQueued, boKey } from "../../hdl.js";

export const STEPS = [
  { id: "keys", short: "Keys", label: "Source keys", required: true,
    title: "Map your source keys",
    why: "Source keys tie the identifier columns in your Excel file to the attributes they fill." },
  { id: "attributes", short: "Attributes", label: "Attributes",
    title: "Check the attributes",
    why: "These decide which columns load, which are required and which identify a record." },
  { id: "rules", short: "Rules", label: "Rules",
    title: "Attach validation rules",
    why: "Rules flag bad records before they reach Oracle. You can validate without them." },
  { id: "excel", short: "Excel", label: "Customer Excel", required: true,
    title: "Transform the customer Excel",
    why: "Your file has to be reshaped to match this component before it can load. This step is mandatory." },
  { id: "oracle", short: "Oracle", label: "Oracle data",
    title: "Fetch Oracle data",
    why: "A delta report compares your data with what Oracle already holds." },
  { id: "validate", short: "Validate", label: "Validate",
    title: "Validate the data",
    why: "Runs every check against the loaded data, so problems show up here and not in Oracle." },
  { id: "review", short: ".dat", label: "Review .dat",
    title: "Review the .dat file",
    why: "This is what will be sent to Oracle. Check it, then confirm." },
  { id: "cloud", short: "Cloud", label: "Send to cloud",
    title: "Send to the cloud instance",
    why: "Queue this business object so it can be uploaded to the workspace's pod." },
];

const done = (note) => ({ state: "done", note });
const todo = (note) => ({ state: "todo", note });
const optional = (note) => ({ state: "optional", note });
const skipped = (note) => ({ state: "skipped", note });
const count = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

const BLOCKED_BY = {
  keys: "Map at least one source key.",
  excel: "Transform the customer Excel. This step is mandatory.",
};

export function stepStatus(id, facts) {
  const s = hdlFor(facts.component);
  switch (id) {
    case "keys":
      return s.sourceKeyValues.length
        ? done(`${count(s.sourceKeyValues.length, "attribute")} mapped`)
        : todo("Map at least one attribute.");
    case "attributes":
      return s.attributesReviewed ? done("Reviewed") : todo("Check the attributes, then confirm.");
    case "rules":
      return facts.activeRules
        ? done(count(facts.activeRules, "active rule"))
        : optional("No rules attached yet.");
    case "excel":
      return s.excelTransformed
        ? done(`transformed_${facts.component}.xlsx`)
        : todo("Transform the customer Excel (mandatory).");
    case "oracle":
      if (facts.component !== "Assignment") return skipped(`Not needed for ${facts.component}.`);
      return s.oracleFetched ? done("Delta report fetched") : optional("Optional. Fetch a delta report.");
    case "validate":
      return s.validated ? done("Validated") : todo("Run the validation checks.");
    case "review":
      return s.datReviewed ? done("Confirmed") : todo("Review the file, then confirm.");
    case "cloud":
      return facts.queued ? done("Queued for upload") : todo("Not queued yet.");
    default:
      throw new Error(`Unknown journey step: ${id}`);
  }
}

/** Required steps still open. Empty once validated: nothing is left to block. */
export function validateBlockers(facts) {
  if (hdlFor(facts.component).validated) return [];
  return STEPS
    .filter((step) => step.required && stepStatus(step.id, facts).state !== "done")
    .map((step) => ({
      id: step.id,
      step: STEPS.indexOf(step) + 1,
      label: step.label,
      reason: BLOCKED_BY[step.id],
    }));
}

export function progress(facts) {
  const finished = STEPS.filter((step) => {
    const { state } = stepStatus(step.id, facts);
    return state === "done" || state === "skipped";
  }).length;
  return { done: finished, total: STEPS.length };
}

/** 0-based index of the first step that still needs doing, or -1. */
export function firstTodoIndex(facts) {
  return STEPS.findIndex((step) => stepStatus(step.id, facts).state === "todo");
}

/** Gather the facts `stepStatus` needs from the live store. */
export function factsFor(store, workspace, domain, bo, component) {
  const active = store
    .appliedRules(workspace.id, component)
    .filter((a) => a.isActive && a.rule.status === "approved");
  return {
    component,
    activeRules: active.length,
    queued: isBoQueued(boKey(workspace.id, domain, bo)),
  };
}
```

- [ ] **Step 5: Run the tests and confirm they pass**

Run: `node --test tests/`
Expected: PASS, 8 tests, 0 failures.

---

### Task 2: Step renderers (attributes table, steps, journey chrome)

**Files:**
- Create: `web/js/views/journey/attributes.js`
- Create: `web/js/views/journey/steps.js`
- Create: `web/js/views/journey/journey.js`

**Interfaces:**
- Consumes: everything Task 1 produces, plus `hdlFor`, `sampleValue`, `boKey`, `isBoQueued` from `../../hdl.js`, `esc`/`plural`/`relTime` from `../../util.js`, `statePill` from `../../ui/chips.js`.
- Produces:
  - `attributes.js`: `hdlPage: { page, pageSize }`, `attributesTable(store, workspace): string`. (`attributeSwitch`, `lookupCell`, `transformCell` are moved in by Task 3's script and stay private.)
  - `steps.js`: `renderStep(id, store, workspace, facts): string`
  - `journey.js`: `renderJourney(store, workspace): { stepper: string, body: string }`
- Action names the markup emits (implemented in Task 3): `goStep` (`data-step`), `prevStep`, `nextStep`, `confirmAttrs`, `confirmDat`, `queueBo`, `downloadBoDat`, `pastRuns`, plus the existing `openSourceKeys`, `transformExcel`, `fetchDeltaReport`, `validateData`, `viewValidation`, `run`, `addRules`, `toggleRule`, `inspectRule`, `detachRule`, `stubAction`, `setPageSize`, `toggleAttr`, `inspectLookup`, `inspectTransform`.

- [ ] **Step 1: Create the attribute table module**

`attributeSwitch`, `lookupCell`, `transformCell` and `hdlPage` are moved into this file verbatim by the script in Task 3, Step 1 (the script appends them below the marker line). Create the file with the marker:

**Create `web/js/views/journey/attributes.js`:**

```js
// The attribute table: which columns load, which are required, which are keys,
// with the lookup and transformation each one uses. Moved out of
// workspaceDetail.js unchanged in behaviour.

import { esc, plural } from "../../util.js";

// @@MOVED-HELPERS@@ (attributeSwitch, hdlPage, lookupCell, transformCell are inserted here)

export function attributesTable(store, workspace) {
  const component = store.sel.component;
  const all = store.attributesFor(component);

  const pageCount = Math.max(1, Math.ceil(all.length / hdlPage.pageSize));
  hdlPage.page = Math.min(hdlPage.page, pageCount);
  const start = (hdlPage.page - 1) * hdlPage.pageSize;
  const rows = all.slice(start, start + hdlPage.pageSize);

  return `
    <div class="panel-header">
      <div><h2>${esc(component)} attributes</h2><p>${plural(all.length, "attribute")}</p></div>
      <div class="page-actions">
        <button class="btn btn-sm" data-act="stubAction" data-label="View existing HDL template">View existing HDL template</button>
        <button class="btn btn-sm" data-act="stubAction" data-label="Upload modified HDL template">Upload modified HDL template</button>
      </div>
    </div>
    <div class="table-wrap"><table class="table">
      <thead><tr>
        <th>Attribute</th><th>Type</th><th>Required</th><th>Key</th>
        <th>Lookup</th><th>Transform</th><th>Include</th>
      </tr></thead>
      <tbody>
      ${rows.map((attr) => `<tr>
        <td class="mono"><b>${esc(attr.name)}</b></td>
        <td class="dim">${esc(attr.type.toLowerCase())}</td>
        <td>${attributeSwitch(store, attr, "required")}</td>
        <td>${attributeSwitch(store, attr, "key")}</td>
        <td>${lookupCell(attr)}</td>
        <td>${transformCell(attr)}</td>
        <td>${attributeSwitch(store, attr, "included")}</td>
      </tr>`).join("")}
      </tbody>
    </table></div>
    <div class="table-foot">
      <div class="page-size">Rows per page
        ${[10, 25, 50].map((n) => `<button class="page-size-opt${hdlPage.pageSize === n ? " active" : ""}"
          data-act="setPageSize" data-size="${n}">${n}</button>`).join("")}
      </div>
      <div class="dim">${all.length ? `${start + 1}–${Math.min(start + hdlPage.pageSize, all.length)} of ${all.length}` : "0 of 0"}</div>
    </div>
    <div class="tab-note">
      How <b>${esc(workspace.name)}</b> loads this component, saved per workspace.
      ${store.isAdmin ? "" : "Only an administrator can change these."}
    </div>`;
}
```

- [ ] **Step 2: Create the step renderers**

**Create `web/js/views/journey/steps.js`:**

```js
// One small renderer per journey step. Each returns the step's content only;
// the title, status and footer come from journey.js. Content that is not a
// table sits in .panel-pad so it lines up with the panel edge.

import { esc, plural } from "../../util.js";
import { statePill } from "../../ui/chips.js";
import { hdlFor, sampleValue } from "../../hdl.js";
import { attributesTable } from "./attributes.js";
import { validateBlockers } from "./status.js";

function keysStep(store, workspace, facts) {
  const state = hdlFor(facts.component);
  const mapped = state.sourceKeyValues;
  return `<div class="panel-pad">
    <div class="hdl-action-row">
      <button class="btn btn-primary" data-act="openSourceKeys">${mapped.length ? "Edit source keys" : "Open source keys editor"}</button>
      ${mapped.length ? `<span class="step-done-tag">✓ ${plural(mapped.length, "attribute")} mapped</span>` : ""}
    </div>
    ${mapped.length
      ? `<div class="src-key-chips" style="margin-top:14px;">${mapped.map((kv) =>
          `<span class="chip chip-accent">{${esc(kv.key)}} = ${esc(kv.value)}</span>`).join("")}</div>`
      : ""}
  </div>`;
}

function attributesStep(store, workspace, facts) {
  const state = hdlFor(facts.component);
  return `${attributesTable(store, workspace)}
    <div class="panel-pad">
      <div class="hdl-action-row">
        ${state.attributesReviewed
          ? `<span class="step-done-tag">✓ Reviewed</span>
             <button class="btn btn-sm" data-act="confirmAttrs">Review again</button>`
          : `<button class="btn btn-primary" data-act="confirmAttrs">Looks right</button>`}
      </div>
    </div>`;
}

function rulesStep(store, workspace, facts) {
  const applied = store.appliedRules(workspace.id, facts.component);
  return `
    <div class="panel-header">
      <div><h2>Rules</h2><p>Checks applied to ${esc(facts.component)} here.</p></div>
      ${store.isAdmin ? `<button class="btn btn-primary btn-sm" data-act="addRules">+ Add rules</button>` : ""}
    </div>
    <div class="row-list">
    ${applied.length
      ? applied.map(({ rule, isActive }) => `<div class="row-item${isActive ? "" : " is-disabled"}">
          <div class="row-main">
            <input type="checkbox" class="checkbox" style="margin-top:2px;"${isActive ? " checked" : ""}
              data-act="toggleRule" data-id="${rule.id}">
            <div>
              <div class="row-title">${esc(rule.name)}
                ${rule.scope === "common" ? '<span class="tag">common</span>' : ""}
                ${rule.status !== "approved" ? statePill("Pending re-approval") : ""}</div>
              <div class="row-meta">${esc(rule.description || "No description")}
                ${rule.status !== "approved"
                  ? ` — edited since it was last approved; it will not run here until an administrator approves it again.`
                  : ""}</div>
            </div>
          </div>
          <div class="row-actions">
            <button class="btn btn-sm" data-act="inspectRule" data-id="${rule.id}">SQL</button>
            ${store.isAdmin ? `<button class="btn btn-sm btn-danger" data-act="detachRule" data-id="${rule.id}">Remove</button>` : ""}
          </div>
        </div>`).join("")
      : `<div class="empty-note">
           Nothing checks ${esc(facts.component)} here yet.
           ${store.isAdmin
             ? `<br><button class="btn btn-primary" data-act="addRules">+ Add rules</button>`
             : `<br>An administrator attaches rules. You can still validate without them.`}
         </div>`}
    </div>`;
}

function excelStep(store, workspace, facts) {
  const component = facts.component;
  const state = hdlFor(component);
  return `<div class="panel-pad">
    <div class="excel-strip">
      <span class="excel-icon">🗂</span>
      <div><b>Excel files</b><div class="dim">Selected Excel:
        <span class="mono">${state.excelTransformed ? `transformed_${esc(component)}.xlsx` : esc(state.sourceFile || `${component}.xlsx`)}</span>
        ${state.excelTransformed ? `<span class="tag" style="margin-left:6px;">Transformed</span>` : ""}
        ${!state.excelTransformed && state.sourceFile ? `<span class="tag" style="margin-left:6px;">Bulk uploaded</span>` : ""}
      </div></div>
      ${state.excelTransformed
        ? `<button class="btn btn-sm" style="margin-left:auto;" data-act="stubAction" data-label="Download transformed Excel">Download transformed Excel</button>`
        : `<button class="btn btn-sm" style="margin-left:auto;" data-act="stubAction" data-label="Choose file">Choose file</button>`}
    </div>
    <div class="hdl-action-row">
      <button class="btn btn-primary" data-act="transformExcel">${state.excelTransformed ? "Transform again" : "Transform customer Excel"}</button>
      ${state.excelTransformed ? `<span class="step-done-tag">✓ transformed_${esc(component)}.xlsx</span>` : ""}
    </div>
  </div>`;
}

function oracleStep(store, workspace, facts) {
  const state = hdlFor(facts.component);
  const canFetch = facts.component === "Assignment";
  return `<div class="panel-pad"><div class="hdl-action-row">
    <button class="btn btn-primary"${canFetch ? "" : " disabled"} data-act="fetchDeltaReport">Fetch delta report</button>
    ${canFetch
      ? (state.oracleFetched ? `<span class="step-done-tag">✓ Delta report fetched</span>` : "")
      : `<span class="dim">Delta report is only available for the Assignment component. Nothing to do here.</span>`}
  </div></div>`;
}

function validateStep(store, workspace, facts) {
  const state = hdlFor(facts.component);
  const blockers = validateBlockers(facts);
  if (blockers.length) {
    return `<div class="panel-pad">
      <div class="jr-blocked">
        <b>Validate is waiting on:</b>
        <ul>${blockers.map((b) => `<li>
          <span><b>${esc(b.label)}</b> — ${esc(b.reason)}</span>
          <button class="btn btn-sm" data-act="goStep" data-step="${b.step}">Go to step</button>
        </li>`).join("")}</ul>
      </div>
      <div class="hdl-action-row"><button class="btn btn-primary" disabled>Validate</button></div>
    </div>`;
  }
  return `<div class="panel-pad">
    <div class="hdl-action-row">
      ${state.validated
        ? `<button class="btn btn-primary" data-act="viewValidation">✓ Validated · view results</button>`
        : `<button class="btn btn-primary" data-act="validateData">Validate</button>`}
      <button class="btn" data-act="run">Run rules</button>
      <button class="btn" data-act="pastRuns">Past runs</button>
    </div>
    <p class="dim" style="margin:14px 0 0;font-size:12px;">
      Validate checks the loaded data against HDL requirements. Run rules executes the rules attached to this component.
    </p>
  </div>`;
}

function reviewStep(store, workspace, facts) {
  const state = hdlFor(facts.component);
  const attrs = store.attributesFor(facts.component).filter((a) => a.included);
  const rows = [0, 1]
    .map((i) => `<span class="kw">MERGE</span>|${attrs.map((a) => esc(sampleValue(a, i))).join("|")}`)
    .join("\n");
  return `<div class="panel-pad">
    <div class="code-block"><span class="kw">METADATA</span>|${esc(facts.component)}|${esc(attrs.map((a) => a.name).join("|"))}
${rows}
<span class="dim2">-- 23 more records</span></div>
    <div class="hdl-action-row">
      <button class="btn" data-act="downloadBoDat">Download .dat</button>
      ${state.datReviewed
        ? `<span class="step-done-tag">✓ Confirmed</span>
           <button class="btn btn-sm" data-act="confirmDat">Review again</button>`
        : `<button class="btn btn-primary" data-act="confirmDat">Looks good</button>`}
    </div>
  </div>`;
}

function cloudStep(store, workspace, facts) {
  const bo = store.sel.bo;
  return `<div class="panel-pad">
    <div class="hdl-action-row">
      <button class="btn ${facts.queued ? "" : "btn-primary"}" data-act="queueBo">${
        facts.queued ? `Remove ${esc(bo)} from the queue` : `Queue ${esc(bo)} for upload`}</button>
      <a class="btn" href="#/cloudUpload">Open Upload to Cloud</a>
      ${facts.queued ? `<span class="step-done-tag">✓ Queued</span>` : ""}
    </div>
    <p class="dim" style="margin:14px 0 0;font-size:12px;">
      Uploads work on a whole business object, so this queues every component under <b>${esc(bo)}</b>.
    </p>
  </div>`;
}

const RENDERERS = {
  keys: keysStep,
  attributes: attributesStep,
  rules: rulesStep,
  excel: excelStep,
  oracle: oracleStep,
  validate: validateStep,
  review: reviewStep,
  cloud: cloudStep,
};

export function renderStep(id, store, workspace, facts) {
  return RENDERERS[id](store, workspace, facts);
}
```

- [ ] **Step 3: Create the journey chrome**

**Create `web/js/views/journey/journey.js`:**

```js
// The stepper, the step panel's chrome (title, why, status) and the Back/Next
// footer. Which step is showing lives in hdlFor(component).step; whether a step
// is done is always derived by status.js.

import { esc } from "../../util.js";
import { hdlFor } from "../../hdl.js";
import { STEPS, stepStatus, progress, firstTodoIndex, factsFor } from "./status.js";
import { renderStep } from "./steps.js";

const PILL = {
  done: ["success", "Done"],
  todo: ["accent", "To do"],
  optional: ["", "Optional"],
  skipped: ["", "Skipped"],
};

const isFinished = (state) => state === "done" || state === "skipped";

function stepperHtml(facts, current, next) {
  const items = STEPS.map((step, i) => {
    const n = i + 1;
    const { state } = stepStatus(step.id, facts);
    const prev = i ? stepStatus(STEPS[i - 1].id, facts).state : null;
    const cls = ["jr-step", `is-${state}`, n === current ? "is-current" : "", i === next ? "is-next" : ""]
      .filter(Boolean).join(" ");
    const mark = state === "done" ? "✓" : state === "skipped" ? "–" : n;
    const line = i ? `<span class="jr-line${isFinished(prev) ? " done" : ""}"></span>` : "";
    return `${line}<button class="${cls}" data-act="goStep" data-step="${n}"
        ${n === current ? 'aria-current="step"' : ""} title="${esc(step.label)}">
      <span class="jr-dot">${mark}</span><span class="jr-label">${esc(step.short)}</span>
    </button>`;
  }).join("");
  return `<div class="jr-stepper">${items}</div>`;
}

function compactHtml(step, current, done, total) {
  return `<div class="jr-compact">
    <span>Step ${current} of ${total} · <b>${esc(step.label)}</b></span>
    <span class="jr-bar" title="${done} of ${total} steps done"><i style="width:${Math.round((done / total) * 100)}%"></i></span>
  </div>`;
}

export function renderJourney(store, workspace) {
  const { domain, bo, component } = store.sel;
  const state = hdlFor(component);
  const facts = factsFor(store, workspace, domain, bo, component);
  const next = firstTodoIndex(facts);

  // First visit to a component: open on the first thing that needs doing.
  if (!state.stepInit) {
    state.stepInit = true;
    state.step = next === -1 ? 1 : next + 1;
  }
  state.step = Math.min(Math.max(state.step, 1), STEPS.length);

  const index = state.step - 1;
  const step = STEPS[index];
  const status = stepStatus(step.id, facts);
  const { done, total } = progress(facts);
  const [pillClass, pillLabel] = PILL[status.state];
  const isLast = index === STEPS.length - 1;

  const footer = `<div class="jr-foot">
    ${index ? `<button class="btn" data-act="prevStep">← Back</button>` : `<span></span>`}
    ${isLast
      ? `<a class="btn btn-primary" href="#/cloudUpload">Open Upload to Cloud</a>`
      : `<button class="btn${isFinished(status.state) ? " btn-primary" : ""}" data-act="nextStep">Next: ${esc(STEPS[index + 1].label)} →</button>`}
  </div>`;

  return {
    stepper: stepperHtml(facts, state.step, next) + compactHtml(step, state.step, done, total),
    body: `<div class="jr-body">
        <div class="jr-head">
          <div><h2>${esc(step.title)}</h2><p>${esc(step.why)}</p></div>
          <div class="jr-status"><span class="pill ${pillClass}">${pillLabel}</span>
            <span class="dim">${esc(status.note)}</span></div>
        </div>
        ${renderStep(step.id, store, workspace, facts)}
      </div>${footer}`,
  };
}
```

- [ ] **Step 4: Syntax check**

Run: `cd "C:/Users/Venkataraman TB/Downloads/Charlie Mockup/Charlie Mockup" && for f in web/js/views/journey/steps.js web/js/views/journey/journey.js; do node --check "$f" && echo "ok $f"; done`
Expected: `ok` for both. (`attributes.js` cannot pass until Task 3 Step 1 fills in the helpers.)

---

### Task 3: Wire the journey into the workspace view

**Files:**
- Modify: `web/js/views/workspaceDetail.js`
- Modify: `web/js/views/journey/attributes.js` (fill the helpers marker)
- Modify: `web/js/store.js:9`

**Interfaces:**
- Consumes: Task 1 and Task 2 exports.
- Produces: the new actions listed in Task 2's Interfaces. `detail.actions` is spread into the Workspaces page by `pages/workspaces.js`, so no other file needs to change.

- [ ] **Step 1: Move the attribute helpers and delete the tab code (script)**

Save this as `tmp_refactor.py` in the project root, run it, then delete it. It asserts every marker exists exactly once, so it fails loudly if the file has drifted.

```python
import re

P = "web/js/views/workspaceDetail.js"
A = "web/js/views/journey/attributes.js"
src = open(P, encoding="utf-8").read()

def once(marker):
    assert src.count(marker) == 1, f"marker not unique/found: {marker!r} ({src.count(marker)})"
    return src.index(marker)

def block(start, end):
    a, b = once(start), once(end)
    assert a < b, f"{start!r} must come before {end!r}"
    return src[a:b]

# 1. Helpers that move to attributes.js (verbatim).
switch = block("function attributeSwitch", "// A component's HDL load setup")
paging = block("// UI-only paging, per session.", "function hdlStepsHeader")
paging = paging.replace("const hdlPage =", "export const hdlPage =")

# 2. Everything that is deleted from workspaceDetail.js.
deletions = [
    block("const TABS = [", "function treePane"),
    switch,
    block("const HDL_STEP_META = [", "// UI-only paging, per session."),
    paging_full := block("// UI-only paging, per session.", "function hdlStepsHeader"),
    block("function hdlStepsHeader", "function openValidationResults"),
    block("function attributesTab", "function runsTab"),
    block("function tabContent", "export function crumb"),
]
for d in deletions:
    assert src.count(d) == 1
    src = src.replace(d, "")

open(P, "w", encoding="utf-8").write(src)

attrs = open(A, encoding="utf-8").read()
marker = "// @@MOVED-HELPERS@@ (attributeSwitch, hdlPage, lookupCell, transformCell are inserted here)\n"
assert attrs.count(marker) == 1
attrs = attrs.replace(marker, switch + paging)
open(A, "w", encoding="utf-8").write(attrs)
print("moved", len(switch) + len(paging), "chars; deleted", len(deletions), "blocks")
```

Run: `cd "C:/Users/Venkataraman TB/Downloads/Charlie Mockup/Charlie Mockup" && python tmp_refactor.py && rm tmp_refactor.py`
Expected: `moved <n> chars; deleted 6 blocks`.

Then confirm the moved file parses:
Run: `node --check web/js/views/journey/attributes.js && echo ok`
Expected: `ok`.

- [ ] **Step 2: Update imports and drop `store.tab`**

In `web/js/views/workspaceDetail.js`, replace the two import blocks (`import { hdlFor, hashCount, ...` and add the journey imports) so the top reads:

```js
import { esc, relTime, plural } from "../util.js";
import { api } from "../api.js";
import { userChip, podChip, statePill } from "../ui/chips.js";
import { openModal, closeModal, confirmModal, updateModal } from "../ui/modal.js";
import { openStructureEditor } from "../wizards/structure.js";
import { runDetail } from "../pages/runs.js";
import { toast } from "../ui/toast.js";
import { openContextMenu } from "../ui/contextMenu.js";
import {
  hdlFor, hashCount, isDatReady, markDatUploaded, buildBoDat, downloadDat,
  boKey, isBoQueued, toggleBoQueued,
} from "../hdl.js";
import { renderJourney } from "./journey/journey.js";
import { hdlPage } from "./journey/attributes.js";
import { STEPS, validateBlockers, progress, factsFor } from "./journey/status.js";
```

In `web/js/store.js`, delete the line `  tab: "attributes",`.

- [ ] **Step 3: Render the journey in place of the tabs**

In `detail.render`, replace the whole returned template (from `return \`<div class="workspace-grid">` to its closing backtick) with:

```js
    const { stepper, body } = renderJourney(store, workspace);
    return `<div class="workspace-grid">
      ${treePane(store, workspace)}
      <div class="detail-pane">
        <div class="panel panel-pad" style="margin-bottom:14px;">
          <div class="page-header" style="margin-bottom:0;">
            <div>
              <h1 style="font-size:20px;">${esc(store.sel.component)}</h1>
              <p>${esc(store.sel.domain)} › ${esc(store.sel.bo)}</p>
            </div>
            <div class="page-actions">
              <button class="btn" data-act="pastRuns">Past runs</button>
              <button class="btn btn-primary" data-act="run">Run validation</button>
            </div>
          </div>
          ${stepper}
        </div>
        <div class="panel jr-panel">${body}</div>
      </div>
    </div>`;
```

- [ ] **Step 4: Add the progress ring to each component in the tree**

In `treePane`, replace the component loop body so each active/inactive node ends with a ring. Replace:

```js
        html += `<div class="tree-node${active ? " active" : ""}" data-act="pickComponent"
             data-domain="${esc(domain)}" data-bo="${esc(bo)}" data-component="${esc(component)}">
          <span style="width:11px"></span>${esc(component)}</div>`;
```

with:

```js
        const { done, total } = progress(factsFor(store, workspace, domain, bo, component));
        html += `<div class="tree-node${active ? " active" : ""}" data-act="pickComponent"
             data-domain="${esc(domain)}" data-bo="${esc(bo)}" data-component="${esc(component)}">
          <span style="width:11px"></span><span class="tree-node-label">${esc(component)}</span>
          <span class="jr-ring" style="--p:${Math.round((done / total) * 100)}"
            title="${done} of ${total} steps done"></span></div>`;
```

- [ ] **Step 5: Replace the step actions**

In `detail.actions`, delete `setTab`, `setHdlStep`, `prevHdlStep`, `nextHdlStep`, and replace them with:

```js
    goStep(el, store, ctx) {
      hdlFor(store.sel.component).step = Number(el.dataset.step);
      ctx.rerender();
    },
    prevStep(el, store, ctx) {
      const state = hdlFor(store.sel.component);
      state.step = Math.max(1, state.step - 1);
      ctx.rerender();
    },
    nextStep(el, store, ctx) {
      const state = hdlFor(store.sel.component);
      state.step = Math.min(STEPS.length, state.step + 1);
      ctx.rerender();
    },
    confirmAttrs(el, store, ctx) {
      const state = hdlFor(store.sel.component);
      state.attributesReviewed = !state.attributesReviewed;
      ctx.rerender();
      if (state.attributesReviewed) toast("Attributes confirmed.", "success");
    },
    confirmDat(el, store, ctx) {
      const state = hdlFor(store.sel.component);
      state.datReviewed = !state.datReviewed;
      ctx.rerender();
      if (state.datReviewed) toast(".dat confirmed.", "success");
    },
    downloadBoDat(el, store) {
      const { domain, bo } = store.sel;
      downloadBoDat(bo, store, store.activeWorkspace().structure[domain][bo]);
    },
    queueBo(el, store, ctx) {
      const workspace = store.activeWorkspace();
      const { domain, bo } = store.sel;
      const nowQueued = toggleBoQueued(boKey(workspace.id, domain, bo));
      ctx.rerender();
      toast(
        nowQueued
          ? `${bo} queued for cloud upload — see it on the Upload to Cloud page.`
          : `${bo} removed from the cloud queue.`,
        nowQueued ? "success" : undefined
      );
    },
    pastRuns(el, store) {
      const workspace = store.activeWorkspace();
      openModal({
        title: `Past runs — ${store.sel.component}`,
        body: () => runsTab(store, workspace),
        foot: () => `<button class="btn btn-primary" data-modal-close>Close</button>`,
        actions: { inspectRun: (target) => showRun(store, Number(target.dataset.id)) },
      });
    },
```

Replace the existing `inspectRun` action with a call to a shared helper, and add the helper above `export const detail`:

```js
function showRun(store, id) {
  const run = store.runs.find((r) => r.id === id);
  openModal({
    title: `Run #${run.id}`,
    body: () => runDetail(run),
    foot: () => `<button class="btn btn-primary" data-modal-close>Close</button>`,
  });
}
```

```js
    inspectRun(el, store) { showRun(store, Number(el.dataset.id)); },
```

- [ ] **Step 6: Guard Validate and drop the old tab jump**

At the top of the `validateData` action, before `const component = store.sel.component;`, add:

```js
      if (validateBlockers(factsFor(store, store.activeWorkspace(), store.sel.domain, store.sel.bo, store.sel.component)).length) {
        toast("Finish the required steps first: source keys and the customer Excel.", "error");
        return;
      }
```

In the `run` action, delete the line `        store.tab = "runs";`.

- [ ] **Step 7: Syntax and unit checks**

Run: `cd "C:/Users/Venkataraman TB/Downloads/Charlie Mockup/Charlie Mockup" && for f in web/js/views/workspaceDetail.js web/js/views/journey/*.js web/js/store.js; do node --check "$f" || echo "FAIL $f"; done; node --test tests/ 2>&1 | tail -8; grep -n 'store\.tab\|setTab\|HDL_STEP_META\|hdlStepAction\|tabContent' web/js -r`
Expected: no `FAIL`, all 8 tests pass, and the final grep prints nothing.

---

### Task 4: Styles

**Files:**
- Modify: `web/css/components.css` (remove `.hdl-steps` block, append `.jr-*`)

**Interfaces:**
- Consumes: the class names emitted by Tasks 2 and 3: `jr-stepper`, `jr-step` (`is-done|is-todo|is-optional|is-skipped|is-current|is-next`), `jr-dot`, `jr-label`, `jr-line`, `jr-compact`, `jr-bar`, `jr-panel`, `jr-body`, `jr-head`, `jr-status`, `jr-foot`, `jr-blocked`, `jr-ring`.

- [ ] **Step 1: Remove the superseded step styles**

Delete the rules for `.hdl-steps`, `.hdl-step`, `.hdl-circle`, `.hdl-step.active .hdl-circle`, `.hdl-step.done .hdl-circle`, `.hdl-label`, `.hdl-step.active .hdl-label`, `.hdl-line`, `.hdl-line.done` (currently `components.css` lines 388-400). Keep `.hdl-action-row` and `.step-done-tag`, which the steps still use.

Run: `grep -n "hdl-steps\|hdl-step\b\|hdl-circle\|hdl-label\|hdl-line" web/css/components.css web/js -r`
Expected: no output.

- [ ] **Step 2: Append the journey styles**

Append to `web/css/components.css`:

```css

/* ---------------------------------------------------------------- journey */
.jr-stepper{display:flex;align-items:flex-start;margin-top:18px;}
.jr-step{flex:0 0 auto;display:flex;flex-direction:column;align-items:center;gap:8px;min-width:0;
  background:none;border:0;padding:0 2px;font:inherit;color:inherit;cursor:pointer;}
.jr-dot{width:34px;height:34px;border-radius:50%;display:grid;place-items:center;
  font-size:12.5px;font-weight:700;border:2px solid var(--border-strong);
  background:var(--surface);color:var(--text-secondary);transition:background .15s,border-color .15s,box-shadow .15s;}
.jr-label{font-size:10.5px;font-weight:600;color:var(--text-tertiary);text-align:center;}
.jr-step.is-done .jr-dot{background:var(--accent-soft);color:var(--accent);border-color:var(--accent);}
.jr-step.is-optional .jr-dot{border-style:dashed;}
.jr-step.is-skipped .jr-dot{border-style:dashed;color:var(--text-tertiary);}
.jr-step.is-next .jr-dot{border-color:var(--accent);color:var(--accent);box-shadow:0 0 0 4px var(--accent-soft);}
.jr-step.is-current .jr-dot{background:var(--accent);border-color:var(--accent);color:var(--accent-contrast);}
.jr-step.is-current .jr-label,.jr-step.is-next .jr-label{color:var(--accent);}
.jr-step:hover .jr-dot{border-color:var(--accent);}
.jr-step:focus-visible{outline:none;}
.jr-step:focus-visible .jr-dot{outline:2px solid var(--accent);outline-offset:3px;}
.jr-line{flex:1;height:2px;background:var(--border);margin-top:16px;min-width:8px;}
.jr-line.done{background:var(--accent);}

.jr-compact{display:none;align-items:center;justify-content:space-between;gap:14px;margin-top:16px;
  font-size:12.5px;color:var(--text-secondary);}
.jr-bar{flex:0 0 96px;height:6px;border-radius:3px;background:var(--surface-2);overflow:hidden;}
.jr-bar i{display:block;height:100%;background:var(--accent);}

.jr-panel{flex:1;min-height:0;display:flex;flex-direction:column;margin-bottom:0;}
.jr-body{flex:1;min-height:0;overflow-y:auto;}
.jr-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;
  padding:20px 22px 16px;border-bottom:1px solid var(--border);}
.jr-head h2{margin:0;font-size:16px;font-weight:700;letter-spacing:-.2px;}
.jr-head p{margin:4px 0 0;font-size:12.5px;color:var(--text-secondary);max-width:62ch;}
.jr-status{display:flex;align-items:center;gap:10px;font-size:12px;}
.jr-foot{display:flex;justify-content:space-between;align-items:center;gap:12px;
  padding:14px 22px;border-top:1px solid var(--border);background:var(--surface);}

.jr-blocked{padding:14px 16px;border-radius:var(--radius-sm);background:var(--warning-soft);
  color:var(--warning);font-size:12.5px;}
.jr-blocked ul{list-style:none;margin:10px 0 0;padding:0;display:flex;flex-direction:column;gap:8px;}
.jr-blocked li{display:flex;align-items:center;justify-content:space-between;gap:12px;}

.jr-ring{flex-shrink:0;width:13px;height:13px;margin-left:auto;border-radius:50%;opacity:.75;
  box-shadow:inset 0 0 0 1.5px currentColor;
  background:conic-gradient(currentColor calc(var(--p, 0) * 1%), transparent 0);}

@media (max-width:720px){
  .jr-stepper{display:none;}
  .jr-compact{display:flex;}
}
@media (prefers-reduced-motion:reduce){
  .jr-dot{transition:none;}
}
```

- [ ] **Step 3: Confirm the file is still valid CSS**

Run: `python - <<'PYEOF'
import re
css = open("web/css/components.css", encoding="utf-8").read()
assert css.count("{") == css.count("}"), (css.count("{"), css.count("}"))
print("braces balanced")
PYEOF`
Expected: `braces balanced`.

---

### Task 5: Browser verification and regression

**Files:** none changed unless a check fails.

- [ ] **Step 1: Start a private server on a fresh port and confirm one listener**

Run: `cd "C:/Users/Venkataraman TB/Downloads/Charlie Mockup/Charlie Mockup" && (python run.py --port 8811 > /tmp/srv.log 2>&1 &); sleep 3; netstat -ano | grep ":8811 " | grep -c LISTEN`
Expected: `1`. (A fresh port matters: stale servers on old ports share sockets on Windows and serve old code.) Then `curl -s -X POST http://127.0.0.1:8811/api/reset -H "X-Charlie-User: admin"`.

- [ ] **Step 2: Admin journey**

Open `http://127.0.0.1:8811/#/workspaces/1` as `admin`, pick Worker › PersonName, and check:
1. The page opens on step 1 (Source keys) and shows eight stepper dots; no console errors.
2. Click step 6 (Validate): the panel lists both blockers and the Validate button is disabled. "Go to step" jumps to step 1 and step 4.
3. Open the Source Keys editor, save one key, close: step 1 shows a check and the blocker list drops to the Excel item.
4. On step 4 click Transform customer Excel: step 4 shows a check; step 6 now shows an enabled Validate button. Click it: the results modal opens and step 6 shows a check.
5. Step 2: click Looks right; step 7: Looks good; step 8: Queue Worker for upload. The tree ring for PersonName reads "8 of 8 steps done"-style full (oracle skipped counts).
6. Next is the primary button on a done step and the secondary style on a todo step; Back works; step 8 shows "Open Upload to Cloud".
7. Past runs opens a modal; Run validation still opens the run detail.

- [ ] **Step 3: Analyst, layout and theme**

1. Switch to `user` (Analyst): the Rules step shows "An administrator attaches rules." and no Add rules button; attribute switches are locked; Looks right still works.
2. Resize to 420px wide: the dots are hidden and "Step N of 8 · Label" with a progress bar shows. Dark theme: dots, ring and blocked banner remain readable.
3. Tab through the stepper: each dot shows a focus outline.

- [ ] **Step 4: Regression**

1. Right-click a business object in the tree: the menu still opens; Queue for cloud upload still works and shows on `#/cloudUpload`.
2. The tree's bulk Excel upload button (⇧) still opens and works.
3. `#/cloudUpload`, `#/pods`, `#/users` still load with no console errors.

- [ ] **Step 5: Clean up**

Reseed (`curl -s -X POST http://127.0.0.1:8811/api/reset -H "X-Charlie-User: admin"`), stop the server on 8811, delete any screenshots from the project folder.
