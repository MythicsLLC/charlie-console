// One small renderer per journey step. Each returns the step's content only;
// the title, status and footer come from journey.js. Content that is not a
// table sits in .panel-pad so it lines up with the panel edge.

import { esc, plural, relTime } from "../../util.js";
import { statePill } from "../../ui/chips.js";
import { hdlFor, sampleValue } from "../../hdl.js";
import { allReports } from "../../reportLibraryData.js";
import { attributesTable } from "./attributes.js";
import { validateBlockers, STEPS } from "./status.js";
import { typeClash } from "./reportMapFlow.js";

function bulkExcelStep(store, workspace, facts) {
  const state = hdlFor(facts.component);
  return `<div class="panel-pad">
    <div class="excel-strip">
      <span class="excel-icon">🗂</span>
      <div><b>Customer Data workbook</b><div class="dim">${state.sourceFile
        ? `<span class="mono">${esc(state.sourceFile)}</span>` : "No file uploaded yet"}</div></div>
      <button class="btn btn-sm btn-primary" style="margin-left:auto;" data-act="bulkUploadHere">${
        state.sourceFile ? "Upload again" : "Choose file"}</button>
    </div>
  </div>`;
}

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
        ${!state.excelTransformed && state.sourceFile ? `<span class="tag" style="margin-left:6px;">Customer Data uploaded</span>` : ""}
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

// The page shows the saved mapping read-only; editing happens in a dialog
// (openReportMapEditor in workspaceDetail.js) that holds the report picker
// and the React Flow canvas / table.
function reportMapStep(store, workspace, facts) {
  const state = hdlFor(facts.component);
  const reports = allReports(store);
  const pod = store.podOf(workspace);
  if (!reports.length) {
    return `<div class="panel-pad"><div class="empty-note" style="padding:18px 0;">
      No reports in the Report Library yet.
      ${store.isAdmin ? `<div style="margin-top:12px;"><a class="btn btn-sm btn-primary" href="#/reportLibrary">Open Report Library</a></div>` : ""}
    </div></div>`;
  }
  const keys = mappableAttributes(store, facts.component, workspace);
  if (!keys.length) {
    const attributesStep = STEPS.findIndex((s) => s.id === "attributes") + 1;
    return `<div class="panel-pad"><div class="jr-blocked"><b>No key attributes to map.</b> Only attributes marked as keys in the
      Attributes step are mapped to report columns, and none of ${esc(facts.component)}'s are yet.
      <div style="margin-top:10px;"><button class="btn btn-sm" data-act="goStep" data-step="${attributesStep}">Go to Attributes</button></div></div></div>`;
  }

  const saved = state.reportMapping;
  const report = saved ? reports.find((r) => r.id === saved.reportId) : null;
  const pairs = saved && report ? livePairs(saved.edges, report, keys) : [];
  const unsaved = draftDiffers(state);
  const byTarget = new Map(pairs.map((p) => [p.target, p.source]));
  const colByName = new Map(report ? report.columns.map((c) => [c.name, c]) : []);

  const head = `<div class="rm-summary">
    <div class="rm-summary-main">
      ${saved && report
        ? `<div class="rm-summary-title">${esc(report.name)}</div>
           <div class="rl-path mono">${esc(report.path)}</div>
           <div class="dim">${pairs.length} of ${plural(keys.length, "key attribute")} mapped · runs on
             <span class="pod-chip">${esc(pod ? pod.name : "no pod")}</span> · saved ${esc(relTime(saved.savedAt))}</div>`
        : saved
          ? `<div class="rm-summary-title">${esc(saved.reportName)}</div>
             <div class="dim">This report is no longer in the Report Library. Pick another in the editor.</div>`
          : `<div class="rm-summary-title">No report mapped yet</div>
             <div class="dim">Map ${esc(facts.component)}'s ${plural(keys.length, "key attribute")} to a BI Publisher report's columns.</div>`}
      ${unsaved ? `<div class="rm-dirty" style="margin-top:4px;">Unsaved changes in the editor — open it to save them.</div>` : ""}
    </div>
    <button class="btn ${saved ? "" : "btn-primary"}" data-act="editReportMap">${saved ? "Edit mapping" : "Map report columns"}</button>
  </div>`;

  if (!saved || !report) return `<div class="panel-pad">${head}</div>`;

  return `<div class="panel-pad">${head}
    <div class="rm-readonly">
      <table class="table rm-table">
        <thead><tr><th>${esc(facts.component)} key attribute</th><th>Type</th><th>${esc(report.name)} column</th><th></th></tr></thead>
        <tbody>${keys.map((a) => {
          const from = byTarget.get(a.name);
          const col = colByName.get(from);
          const warn = from ? typeClash(col, a) : false;
          return `<tr class="${warn ? "is-warn" : from ? "is-linked" : ""}">
            <td><span class="mono">${esc(a.name)}</span>${a.required && !from ? `<span class="rm-req" title="Required — not mapped"> *</span>` : ""}</td>
            <td class="dim">${esc([a.type, a.key ? "key" : "", a.required ? "req" : ""].filter(Boolean).join(" · "))}</td>
            <td>${from
              ? `<span class="mono">${esc(from)}</span>${col && col.label && col.label !== from ? ` <span class="dim">— ${esc(col.label)}</span>` : ""}`
              : `<span class="dim">Not mapped</span>`}</td>
            <td class="rm-table-flag">${warn ? `<span class="rm-flag warn">check type</span>` : from ? `<span class="rm-ok">✓</span>` : ""}</td>
          </tr>`;
        }).join("")}</tbody>
      </table>
    </div>
  </div>`;
}

/** Saved or draft pairs, minus any that point at a column renamed or removed
 *  in the Report Library, or an attribute that's no longer a key. */
export function livePairs(edges, report, attributes) {
  const columns = new Set(report.columns.map((c) => c.name));
  const attrs = new Set(attributes.map((a) => a.name));
  return (edges || []).filter((p) => columns.has(p.source) && attrs.has(p.target));
}

// The editor keeps its draft when the dialog is closed without saving.
function draftDiffers(state) {
  const draft = state.reportMapDraft;
  if (!draft || !draft.edges) return false;
  const saved = state.reportMapping;
  if (!saved) return draft.edges.length > 0;
  const key = (edges) => edges.map((p) => `${p.source}->${p.target}`).sort().join();
  return draft.reportId !== saved.reportId || key(draft.edges) !== key(saved.edges);
}

/** The attributes a report column can be mapped onto: the component's key
 *  attributes, as switched on in the Attributes step (workspace overrides
 *  included), and only those that load. */
export function mappableAttributes(store, component, workspace) {
  return store.attributesFor(component, workspace).filter((a) => a.key && a.included !== false);
}

/** The report the mapping canvas is showing: the draft's, else the saved
 *  mapping's, else the first one in the library. */
export function reportMapReport(state, reports) {
  const want = (state.reportMapDraft || state.reportMapping || {}).reportId;
  return reports.find((r) => r.id === want) || reports[0];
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
      Validate checks your data against HDL requirements. Run rules runs this component's rules.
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

const RENDERERS = {
  bulkExcel: bulkExcelStep,
  keys: keysStep,
  attributes: attributesStep,
  rules: rulesStep,
  excel: excelStep,
  oracle: oracleStep,
  reportMap: reportMapStep,
  validate: validateStep,
  review: reviewStep,
};

export function renderStep(id, store, workspace, facts) {
  return RENDERERS[id](store, workspace, facts);
}
