// The detail half of the Workspaces page: HDL structure on the left, the
// selected component on the right. Rendered in place of the list once a
// workspace is opened, so there is one page rather than two.

import { esc, relTime, plural } from "../util.js";
import { api } from "../api.js";
import { userChip, podChip, statePill } from "../ui/chips.js";
import { openModal, closeModal, confirmModal, updateModal } from "../ui/modal.js";
import { openStructureEditor } from "../wizards/structure.js";
import { runDetail } from "../pages/runs.js";
import { toast } from "../ui/toast.js";
import {
  hdlFor, hashCount, buildBoDat, downloadDat,
  boKey, isBoQueued,
} from "../hdl.js";
import { renderJourney } from "./journey/journey.js";
import { mountReportFlow, unmountReportFlow } from "./journey/reportMapFlow.js";
import { reportMapReport, mappableAttributes, livePairs } from "./journey/steps.js";
import { allReports, CATEGORIES, categoryOf } from "../reportLibraryData.js";
import { boQueueReadiness, topLevelOf, childrenOf, catalogFlag } from "../hdlLibraryData.js";
import { hdlPage } from "./journey/attributes.js";
import { renderWorkbench, dockBrowser, togglePin, siblings, showShortcuts } from "./dark/workbench.js";
import { openBoBundleModal, downloadValidatedBundle } from "./bundle.js";
import { renderBoScreen, isBoView, setBoView } from "./boScreen.js";
import { openPushDialog } from "./pushStatus.js";
import { isDark } from "../theme.js";
import { STEPS, validateBlockers, progress, factsFor } from "./journey/status.js";

// Keyed "workspaceId|component" — collapsed shut by default is wrong for a
// tree people expect to see fully, so this only ever holds nodes someone
// explicitly collapsed; everything else (including a newly-nested
// sub-component) starts open.
export const collapsedComponentNodes = new Set();

// The HDL structure pane folds down to a slim rail, like the main navigation,
// and stays that way across workspaces and reloads. (The dark workbench's
// column browser shares the setting.)
const TREE_KEY = "charlie-tree-collapsed";
let treeCollapsed = false;
try {
  treeCollapsed = localStorage.getItem(TREE_KEY) === "1";
} catch (err) {
  /* ignore */
}
export const isTreeCollapsed = () => treeCollapsed;

function treePane(store, workspace) {
  if (treeCollapsed) {
    return `<aside class="tree-panel is-collapsed" data-act="toggleTree" title="Show HDL structure">
      <button class="icon-btn icon-btn-sm tree-toggle" data-act="toggleTree"
        aria-label="Show HDL structure" aria-expanded="false">»</button>
      <span class="tree-rail-label">HDL structure</span>
    </aside>`;
  }
  const pod = store.podOf(workspace);
  let html = `<aside class="tree-panel">
    <button class="icon-btn icon-btn-sm tree-toggle" data-act="toggleTree"
      title="Hide HDL structure" aria-label="Hide HDL structure" aria-expanded="true">«</button>
    <div class="tree-context">${esc(workspace.name)}</div>
    <div class="tree-pod">${podChip(pod)}<span>${esc(pod ? pod.env : "")}</span></div>
    <a class="tree-switch" href="#/workspaces">‹ All workspaces</a>
    <div class="tree-head">HDL structure
      ${store.isAdmin ? `<a class="tree-edit" data-act="editStructure">edit</a>` : ""}
    </div>
    <div>`;

  for (const module of Object.keys(workspace.structure)) {
    const openModule = module === store.sel.module;
    html += `<div class="tree-node" data-act="pickModule" data-module="${esc(module)}">
      <span class="tree-caret">${openModule ? "⌄" : "›"}</span><b>${esc(module)}</b></div>`;
    if (!openModule) continue;

    html += `<div class="tree-indent">`;
    for (const bo of Object.keys(workspace.structure[module])) {
      const openBo = bo === store.sel.bo;
      const queued = isBoQueued(boKey(workspace.id, module, bo));
      const boProgress = boQueueReadiness(store, module, bo, workspace.structure[module][bo]);
      const boActive = isBoView() && openBo;
      html += `<div class="tree-node${boActive ? " active" : ""}" data-act="pickBo" data-module="${esc(module)}" data-bo="${esc(bo)}"
           title="Open ${esc(bo)}: .dat files and cloud upload">
        <span class="tree-caret">${openBo ? "⌄" : "›"}</span>
        <b class="tree-node-label">${esc(bo)}</b>
        <span class="tree-bo-progress${boProgress.ready ? " is-ready" : ""}"
          title="${boProgress.validated} of ${boProgress.total} mandatory components validated (for reference only — doesn't block cloud upload)">${boProgress.validated}/${boProgress.total}</span>
        ${queued ? `<span class="tree-cloud-badge" title="Queued for cloud upload">☁</span>` : ""}
      </div>`;
      if (!openBo) continue;

      const components = workspace.structure[module][bo];
      html += `<div class="tree-indent">${topLevelOf(store, components)
        .map((c) => componentNode(store, workspace, module, bo, components, c)).join("")}</div>`;
    }
    html += `</div>`;
  }
  return html + `</div></aside>`;
}

// One component's row in the tree, plus — recursively — any sub-components
// nested under it (see componentParents), indented one level further in,
// the same nesting the catalog shows. Always reads the live catalog
// relationships, so a nesting change made in the HDL Library shows up here
// immediately, with no separate sync step.
function componentNode(store, workspace, module, bo, components, component) {
  const active = !isBoView() && component === store.sel.component;
  const { done, total } = progress(factsFor(store, workspace, module, bo, component));
  const kids = childrenOf(store, components, component);
  const mandatory = catalogFlag(store.data.catalogStatus, "mandatory", module, bo, component);
  const key = `${workspace.id}|${component}`;
  const open = !collapsedComponentNodes.has(key);
  let html = `<div class="tree-node${active ? " active" : ""}" data-act="pickComponent"
       data-module="${esc(module)}" data-bo="${esc(bo)}" data-component="${esc(component)}">
    ${kids.length
      ? `<span class="tree-caret tree-caret-btn" data-act="toggleComponentNode" data-key="${esc(key)}"
           role="button" aria-expanded="${open}" title="${open ? "Collapse" : "Expand"} sub-components">${open ? "⌄" : "›"}</span>`
      : `<span style="width:11px"></span>`}
    <span class="tree-node-label">${esc(component)}</span>
    ${mandatory ? `<span class="tree-req-mark${hdlFor(component).validated ? " is-done" : ""}"
      title="Mandatory component${hdlFor(component).validated ? " — validated" : " — not validated yet"}">*</span>` : ""}
    <span class="jr-ring" style="--p:${Math.round((done / total) * 100)}"
      title="${done} of ${total} steps done"></span></div>`;
  if (kids.length && open) {
    html += `<div class="tree-indent">${kids
      .map((c) => componentNode(store, workspace, module, bo, components, c)).join("")}</div>`;
  }
  return html;
}

// The report mapping editor: report picker plus the React Flow canvas (or its
// table view) in a wide dialog, over the read-only summary on the page. The
// canvas is React, so it's mounted into the dialog after each paint and
// unmounted when the dialog closes. Edits live in the component's draft, so
// closing without saving keeps them for next time.
function openReportMapEditor(store, ctx) {
  const workspace = store.activeWorkspace();
  const component = store.sel.component;
  const state = hdlFor(component);
  const reports = allReports(store);
  const attributes = mappableAttributes(store, component, workspace);
  const pod = store.podOf(workspace);

  const current = () => reportMapReport(state, reports);
  const pairsFor = (m, report) => (m && m.reportId === report.id && m.edges ? livePairs(m.edges, report, attributes) : null);

  openModal({
    title: `Report mapping — ${component}`,
    size: "wide",
    body: () => {
      const report = current();
      return `<div class="rm-pick">
          <div class="form-field" style="flex:1;max-width:420px;"><label for="rmReport">Report</label>
            <select id="rmReport" data-act="pickMapReport">${CATEGORIES.map((c) => {
              const inCat = reports.filter((r) => categoryOf(r) === c.id);
              return inCat.length ? `<optgroup label="${esc(c.label)}">${inCat.map((r) =>
                `<option value="${r.id}"${r.id === report.id ? " selected" : ""}>${esc(r.name)}</option>`).join("")}</optgroup>` : "";
            }).join("")}</select></div>
          <div class="rm-pick-meta">
            <div class="rl-path mono">${esc(report.path)}</div>
            <div class="dim">${plural(report.columns.length, "column")} · runs on
              <span class="pod-chip">${esc(pod ? pod.name : "no pod")}</span> (this workspace's pod)</div>
          </div>
          <a class="btn btn-sm" href="#/reportLibrary">Report Library</a>
        </div>
        <div id="reportFlow" class="rm-canvas"></div>
        <p class="dim" style="margin:10px 0 0;font-size:12px;">
          ${esc(component)}'s key attributes are on the left; the report's columns, as configured on its Columns tab
          in the Report Library, are on the right. On the canvas, drag between an attribute's dot and a column's
          (click a line and press Backspace to remove it); in the table, pick a column for each attribute.
          An attribute takes one column; a column can feed several.
        </p>`;
    },
    foot: () => `<button class="btn" data-modal-close>Close</button>`,
    actions: {
      pickMapReport(el) {
        // No edges yet: the canvas starts from the saved mapping if it's for this report.
        state.reportMapDraft = { reportId: Number(el.value), reportName: "", edges: null };
        updateModal();
      },
    },
    onPaint(body) {
      const report = current();
      const saved = pairsFor(state.reportMapping, report) || [];
      mountReportFlow(body.querySelector("#reportFlow"), {
        report,
        component,
        attributes,
        edges: pairsFor(state.reportMapDraft, report) || saved,
        savedEdges: saved,
        onChange(edges) {
          state.reportMapDraft = { reportId: report.id, reportName: report.name, edges };
        },
        onSave(edges) {
          state.reportMapping = edges.length
            ? { reportId: report.id, reportName: report.name, edges, savedAt: new Date().toISOString() }
            : null;
          state.reportMapDraft = null;
          toast(edges.length
            ? `Saved ${edges.length} ${edges.length === 1 ? "mapping" : "mappings"} from ${report.name}.`
            : `Cleared the report mapping for ${component}.`, "success");
          closeModal(); // onClose rerenders the page
        },
      });
    },
    onClose() {
      unmountReportFlow();
      // The page's summary notes a draft left unsaved.
      ctx.rerender();
    },
  });
}

// Customer Data upload: one Excel file for every component under a business object,
// instead of uploading each component's file one at a time from its own
// attributes tab. Opens as a modal so it works from wherever the tree is.
function openBulkUploadModal(store, ctx, module, bo) {
  const components = store.activeWorkspace().structure[module][bo];
  let fileName = null;

  const current = components.map((c) => hdlFor(c).sourceFile).find(Boolean) || null;

  openModal({
    title: `Upload Customer Data — ${bo}`,
    body: () => `
      <p class="pick-intro">One workbook for all of <b>${esc(bo)}</b>, with a sheet per component.</p>
      ${current && !fileName ? `<div class="excel-current">Replaces <span class="mono">${esc(current)}</span>.
        Transformed files will need regenerating.</div>` : ""}
      <div class="excel-strip" style="margin:0 0 16px;">
        <span class="excel-icon">🗂</span>
        <div><b>Excel workbook</b><div class="dim">${fileName ? `<span class="mono">${esc(fileName)}</span>` : "No file selected"}</div></div>
        <button class="btn btn-sm" style="margin-left:auto;" data-act="chooseFile">${fileName ? "Choose another" : "Choose file"}</button>
      </div>
      <div class="excel-sheets">
        <div class="excel-sheets-head"><span>Sheet</span><span>Loads</span><span></span></div>
        ${components.map((component) => `<div class="excel-sheet">
          <span class="mono">${esc(component)}</span>
          <span>${esc(component)}</span>
          ${hdlFor(component).sourceFile
            ? `<span class="pill success"><span class="pill-dot"></span>Uploaded</span>`
            : `<span class="pill">Not yet</span>`}
        </div>`).join("")}
      </div>`,
    foot: () => `
      <button class="btn" data-modal-close>Cancel</button>
      <button class="btn btn-primary"${fileName ? "" : " disabled"} data-act="upload">${
        current ? "Replace workbook" : "Upload workbook"}</button>`,
    actions: {
      chooseFile() {
        fileName = `${bo.replace(/\s+/g, "_")}_customer_data.xlsx`;
        updateModal();
      },
      upload() {
        if (!fileName) return;
        for (const component of components) {
          const state = hdlFor(component);
          state.sourceFile = fileName;
          state.excelTransformed = false;
          // Step 1 is now done for every component in the BO: skip past it.
          if (!state.stepInit || state.step <= 1) {
            state.stepInit = true;
            state.step = 2;
          }
        }
        closeModal();
        ctx.rerender();
        toast(`Uploaded ${fileName} → ${plural(components.length, "component")} in ${bo}`, "success");
      },
    },
  });
}

function downloadBoDat(bo, store, components) {
  const fileName = `${bo.replace(/\s+/g, "_")}.dat`;
  downloadDat(fileName, buildBoDat(store, components, store.activeWorkspace()));
  toast(`Downloaded ${fileName}`, "success");
}

// -- tabs -------------------------------------------------------------------
// A component's HDL load setup: the attribute table (extended with lookup
// and transformation columns), the source Excel it loads from, and the
// step-by-step path from source keys to a validated run. Everything past the
// attribute switches is a client-side walkthrough only — nothing here calls
// the server, and it resets on reload.
const LOOKUP_TABLES = {
  legislation_code: {
    codeName: "legislation code", showFlag: false,
    rows: [
      ["AD", "AD"], ["AE", "AE"], ["AF", "AF"], ["AG", "AG"], ["AI", "AI"],
      ["AL", "AL"], ["AM", "AM"], ["AN", "AN"], ["AO", "AO"], ["AQ", "AQ"],
      ["AR", "AR"], ["AS", "AS"], ["AT", "AT"], ["AU", "AU"], ["AW", "AW"],
      ["AX", "AX"], ["AZ", "AZ"], ["BA", "BA"], ["BB", "BB"], ["BD", "BD"],
      ["BE", "BE"], ["BF", "BF"], ["BG", "BG"], ["FR", "FR"], ["DE", "DE"],
      ["GB", "GB"], ["US", "US"],
    ],
  },
  serp_suffix: {
    codeName: "serp_suffix", showFlag: true,
    rows: [
      ["II", "Second"], ["III", "Third"], ["IV", "Fourth"], ["JR", "Junior"],
      ["MD", "Doctor of Medicine"], ["PHD", "Doctor of Philosophy"],
      ["RN", "Registered Nurse"], ["SR", "Senior"], ["V", "Fifth"],
    ],
  },
  name_type: { codeName: "name type", showFlag: true, rows: [["GLOBAL", "Global name"], ["LOCAL", "Local name"]] },
  assignment_type: { codeName: "assignment type", showFlag: true, rows: [["E", "Employee"], ["C", "Contingent worker"]] },
  entry_type: { codeName: "entry type", showFlag: true, rows: [["E", "Earnings"], ["R", "Recurring"]] },
  national_identifier_type: {
    codeName: "national identifier type", showFlag: true,
    rows: [["SSN", "Social Security Number"], ["PASSPORT", "Passport"], ["NATIONAL_ID", "National ID"]],
  },
  worker_type: { codeName: "worker type", showFlag: true, rows: [["EMP", "Employee"], ["CWK", "Contingent worker"]] },
  classification_code: { codeName: "classification code", showFlag: true, rows: [["COST_CENTER", "Cost center"], ["DEPARTMENT", "Department"]] },
  department_status: { codeName: "department status", showFlag: true, rows: [["ACTIVE", "Active"], ["INACTIVE", "Inactive"]] },
};

function openValidationResults(component, state) {
  const result = state.lastValidation || { passed: 0, failed: 0, delta: "No" };
  let tab = "overall";
  openModal({
    title: "Validation Results",
    body: () => `
      <div class="segmented" style="margin-top:0;margin-bottom:16px;">
        <div class="seg-item${tab === "overall" ? " active" : ""}" data-act="setVrTab" data-tab="overall">Overall Validation</div>
        <div class="seg-item${tab === "cross" ? " active" : ""}" data-act="setVrTab" data-tab="cross">Cross-File Validation</div>
      </div>
      ${tab === "overall"
        ? `<p style="margin:0 0 10px;font-weight:700;color:var(--success);">Validation successful!</p>
           <div class="verdict ok">
             <div>Passed records: <b>${result.passed}</b></div>
             <div>Failed records: <b>${result.failed}</b></div>
             <div>Delta validation: <b>${esc(result.delta)}</b></div>
             <div>Report comparison: <b>${result.report
               ? `${result.report.attributes} mapped ${result.report.attributes === 1 ? "attribute" : "attributes"} against ${esc(result.report.name)} — ${
                   result.report.mismatches ? `${result.report.mismatches} ${result.report.mismatches === 1 ? "mismatch" : "mismatches"}` : "all match"}`
               : "No report mapped"}</b></div>
           </div>`
        : `<div class="empty-note">No cross-file rules attached to this workspace yet.</div>`}`,
    foot: () => tab === "overall"
      ? `<button class="btn btn-primary" style="background:var(--success);border-color:transparent;" data-act="viewRecords">View passed records (.DAT)</button>
         <button class="btn" data-modal-close>Close</button>`
      : `<button class="btn" data-modal-close>Close</button>`,
    actions: {
      setVrTab(target) { tab = target.dataset.tab; updateModal(); },
      viewRecords() { toast("Opening .DAT preview — not wired up in this mockup."); },
    },
  });
}

function runsTab(store, workspace) {
  const runs = store.runsFor(workspace.id, store.sel.component);
  return `<div class="table-wrap"><table class="table">
    <thead><tr><th>Run</th><th>Result</th><th>Records</th><th>By</th><th>When</th><th></th></tr></thead>
    <tbody>
    ${runs.length
      ? runs.map((run) => `<tr>
          <td class="num">#${run.id}</td>
          <td>${statePill(run.status)}</td>
          <td class="num">${run.records}</td>
          <td>${userChip(run.executed_by)}</td>
          <td class="dim">${esc(relTime(run.at))}</td>
          <td class="right"><button class="btn btn-sm" data-act="inspectRun" data-id="${run.id}">Detail</button></td>
        </tr>`).join("")
      : `<tr><td colspan="6" class="empty-note">No runs yet.</td></tr>`}
    </tbody>
  </table></div>`;
}

export function crumb(store) {
  const workspace = store.activeWorkspace();
  if (!workspace) return ["Workspaces"];
  if (isBoView() && store.sel.bo) return [workspace.name, store.sel.module, store.sel.bo];
  return [workspace.name, store.sel.bo, store.sel.component].filter(Boolean);
}

function showRun(store, id) {
  const run = store.runs.find((r) => r.id === id);
  openModal({
    title: `Run #${run.id}`,
    body: () => runDetail(run),
    foot: () => `<button class="btn btn-primary" data-modal-close>Close</button>`,
  });
}

export const detail = {
  // Dark theme: the workbench layout (views/dark/workbench.js).
  renderDark: (store) => renderWorkbench(store),

  render(store) {
    // The page only renders this once the URL names a workspace.
    const workspace = store.activeWorkspace();
    if (isBoView() && store.sel.bo) {
      return `<div class="workspace-grid">
        ${treePane(store, workspace)}
        <div class="detail-pane bo-pane">${renderBoScreen(store, workspace)}</div>
      </div>`;
    }
    const { stepper, body } = renderJourney(store, workspace);
    return `<div class="workspace-grid">
      ${treePane(store, workspace)}
      <div class="detail-pane">
        <div class="panel jr-top">
          <div class="jr-title">
            <h1>${esc(store.sel.component)}</h1>
            <p>${esc(store.sel.module)} › ${esc(store.sel.bo)}</p>
          </div>
          ${stepper}
        </div>
        <div class="panel jr-panel">${body}</div>
      </div>
    </div>`;
  },

  actions: {
    editReportMap(el, store, ctx) {
      openReportMapEditor(store, ctx);
    },
    pickModule(el, store, ctx) {
      setBoView(false);
      store.select({ module: el.dataset.module, bo: null, component: null });
      ctx.rerender();
    },
    // A business object opens its own screen (views/boScreen.js).
    pickBo(el, store, ctx) {
      setBoView(true);
      store.select({ module: el.dataset.module, bo: el.dataset.bo, component: null });
      ctx.rerender();
    },
    // The Create DAT file card's corner button: the validated components, bundled.
    boDownloadHdl(el, store) {
      downloadValidatedBundle(store, el.dataset.module, el.dataset.bo);
    },
    // The Push to cloud card: push a DAT file and watch it land (pushStatus.js).
    openPush(el, store, ctx) {
      openPushDialog(store, ctx, store.activeWorkspace().id, el.dataset.module, el.dataset.bo);
    },
    pickComponent(el, store, ctx) {
      setBoView(false);
      store.select({ module: el.dataset.module, bo: el.dataset.bo, component: el.dataset.component });
      // Dark workbench: a component is chosen, so the browser folds away.
      if (isDark()) dockBrowser(store.sel.wsId);
      ctx.rerender();
    },
    wbPin(el, store, ctx) {
      togglePin();
      ctx.rerender();
    },
    // Dark workbench: step through the business object's components.
    wbSibling(el, store, ctx) {
      const list = siblings(store, store.activeWorkspace());
      const next = list[list.indexOf(store.sel.component) + Number(el.dataset.dir)];
      if (!next) return;
      setBoView(false);
      store.select({ component: next });
      dockBrowser(store.sel.wsId);
      ctx.rerender();
    },
    wbGoTo(el, store, ctx) {
      setBoView(false);
      store.select({ component: el.dataset.component });
      dockBrowser(store.sel.wsId);
      ctx.rerender();
    },
    wbShortcuts() { showShortcuts(); },
    // Both themes' HDL structure: pick validated components → one <BO>.dat.
    bundleBo(el, store, ctx) {
      openBoBundleModal(store, ctx, el.dataset.module, el.dataset.bo);
    },
    toggleTree(el, store, ctx) {
      treeCollapsed = !treeCollapsed;
      try {
        localStorage.setItem(TREE_KEY, treeCollapsed ? "1" : "0");
      } catch (err) {
        /* ignore */
      }
      ctx.rerender();
    },
    toggleComponentNode(el, store, ctx) {
      const key = el.dataset.key;
      if (collapsedComponentNodes.has(key)) collapsedComponentNodes.delete(key);
      else collapsedComponentNodes.add(key);
      ctx.rerender();
    },
    uploadBo(el, store, ctx) {
      const { module, bo } = el.dataset;
      openBulkUploadModal(store, ctx, module, bo);
    },
    bulkUploadHere(el, store, ctx) {
      const { module, bo } = store.sel;
      openBulkUploadModal(store, ctx, module, bo);
    },
    editStructure(el, store, ctx) { openStructureEditor(store, ctx, store.activeWorkspace()); },

    setPageSize(el, store, ctx) {
      hdlPage.pageSize = Number(el.dataset.size);
      hdlPage.page = 1;
      ctx.rerender();
    },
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
      const { module, bo } = store.sel;
      downloadBoDat(bo, store, store.activeWorkspace().structure[module][bo]);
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
    stubAction(el) {
      toast(`${el.dataset.label} — not wired up in this mockup.`);
    },
    transformExcel(el, store, ctx) {
      hdlFor(store.sel.component).excelTransformed = true;
      ctx.rerender();
      toast("Excel file transformed successfully!", "success");
    },
    fetchDeltaReport(el, store, ctx) {
      if (store.sel.component !== "Assignment") return;
      hdlFor(store.sel.component).oracleFetched = true;
      ctx.rerender();
      toast("Delta report fetched.", "success");
    },
    validateData(el, store, ctx) {
      const { module, bo } = store.sel;
      const blockers = validateBlockers(factsFor(store, store.activeWorkspace(), module, bo, store.sel.component));
      if (blockers.length) {
        toast(`Finish the required steps first: ${blockers.map((b) => b.label).join(", ")}.`, "error");
        return;
      }
      const component = store.sel.component;
      const state = hdlFor(component);
      state.validated = true;
      state.validatedAt = Date.now();
      state.lastValidation = {
        passed: hashCount(component, 5, 2),
        failed: 0,
        delta: state.oracleFetched ? "Yes" : "No",
        // Mockup: the mapped attributes are "compared" against the report's rows.
        report: state.reportMapping ? {
          name: state.reportMapping.reportName,
          attributes: state.reportMapping.edges.length,
          mismatches: hashCount(component + state.reportMapping.reportName, 4, 0),
        } : null,
      };
      ctx.rerender();
      openValidationResults(component, state);
    },
    viewValidation(el, store) {
      const component = store.sel.component;
      openValidationResults(component, hdlFor(component));
    },
    inspectLookup(el, store) {
      const attr = store.attributesFor(store.sel.component).find((a) => a.name === el.dataset.attribute);
      const table = LOOKUP_TABLES[attr.lookupValue];
      openModal({
        title: `Lookup values for ${attr.name}`,
        body: () => !table
          ? `<div class="empty-note">No sample values captured for this lookup.</div>`
          : `<div class="table-wrap" style="max-height:360px;overflow-y:auto;"><table class="table">
              <thead><tr><th>Code_Name</th><th>Value</th><th>Meaning</th><th>Enabled_Flag</th><th>Effective_Date</th></tr></thead>
              <tbody>
              ${table.rows.map(([value, meaning]) => `<tr>
                <td class="mono dim">${esc(table.codeName)}</td>
                <td class="mono"><b>${esc(value)}</b></td>
                <td>${esc(meaning)}</td>
                <td class="dim">${table.showFlag ? "Y" : ""}</td>
                <td class="dim">–</td>
              </tr>`).join("")}
              </tbody>
            </table></div>`,
        foot: () => `<button class="btn btn-primary" data-modal-close>Close</button>`,
      });
    },
    inspectTransform(el, store) {
      const attr = store.attributesFor(store.sel.component).find((a) => a.name === el.dataset.attribute);
      openModal({
        title: `Transformation for ${attr.name}`,
        body: () => `<p class="pick-intro">${esc(attr.dataTransformation)}</p>
          <p class="pick-intro dim">Applied while loading <b>${esc(store.sel.component)}</b>, before the record is written to the staging table.</p>`,
        foot: () => `<button class="btn btn-primary" data-modal-close>Close</button>`,
      });
    },
    openSourceKeys(el, store, ctx) {
      const component = store.sel.component;
      const state = hdlFor(component);
      const attrs = store.attributesFor(component);
      const tokens = [component, "MERGE", "Iterator"];
      let selected = "METADATA";
      let filter = "";

      openModal({
        title: "Source Keys Editor",
        body: () => `
          <p class="pick-intro dim" style="margin-top:-6px;">${esc(component)}</p>
          <div class="src-keys-grid">
            <div>
              <div class="src-keys-head">Filled attribute values</div>
              ${state.sourceKeyValues.length
                ? `<div class="row-list" style="border:1px solid var(--border);border-radius:var(--radius-sm);">
                    ${state.sourceKeyValues.map((kv, i) => `<div class="row-item" style="padding:8px 12px;">
                      <div class="mono" style="font-size:12px;"><b>{${esc(kv.key)}}</b><div class="dim">${esc(kv.value)}</div></div>
                      <button class="icon-btn icon-btn-sm" data-act="removeSourceKey" data-index="${i}" title="Remove">✕</button>
                    </div>`).join("")}
                  </div>`
                : `<div class="empty-note" style="padding:24px 10px;">No values filled yet.</div>`}
            </div>
            <div>
              <div class="src-keys-head">Select source key attribute</div>
              <select class="src-key-select" data-act="pickSourceAttr">
                <option value="METADATA"${selected === "METADATA" ? " selected" : ""}>METADATA</option>
                ${attrs.map((a) => `<option value="${esc(a.name)}"${selected === a.name ? " selected" : ""}>${esc(a.name)}</option>`).join("")}
              </select>
              <div class="src-key-row">
                <input id="srcKeyValue" type="text" placeholder="Enter value for {${esc(selected)}}…">
                <button class="btn btn-primary btn-sm" data-act="saveSourceKey">Save</button>
              </div>
              <div class="field-hint">Click chips below to insert into the input field:</div>
              <div class="src-key-chips">
                <span class="chip chip-accent" data-act="insertToken" data-token="${esc(tokens[0])}">{${esc(tokens[0])}}</span>
                <span class="chip chip-warning" data-act="insertToken" data-token="${esc(tokens[1])}">${esc(tokens[1])}</span>
                <span class="chip chip-success" data-act="insertToken" data-token="${esc(tokens[2])}">${esc(tokens[2])}</span>
              </div>
              <div class="field-hint" style="margin-top:14px;">Attributes (${attrs.length})</div>
              <input class="src-key-filter" id="srcKeyFilter" placeholder="Filter attributes…">
              <div class="src-key-chips">
                ${attrs.map((a) => `<span class="chip src-attr-chip" data-name="${esc(a.name.toLowerCase())}"
                    data-act="insertToken" data-token="${esc(a.name)}">{${esc(a.name)}}</span>`).join("")}
              </div>
            </div>
          </div>`,
        foot: () => `<span class="dim" style="margin-right:auto;">${plural(state.sourceKeyValues.length, "attribute")} mapped</span>
          <button class="btn" data-act="closeSourceKeys">Cancel</button>
          <button class="btn btn-primary" data-act="closeSourceKeys">Done</button>`,
        onPaint(bodyEl) {
          const filterInput = bodyEl.querySelector("#srcKeyFilter");
          if (filterInput) {
            filterInput.value = filter;
            filterInput.oninput = () => {
              filter = filterInput.value.trim().toLowerCase();
              bodyEl.querySelectorAll(".src-attr-chip").forEach((chip) => {
                chip.style.display = chip.dataset.name.includes(filter) ? "" : "none";
              });
            };
          }
        },
        actions: {
          pickSourceAttr(target) {
            selected = target.value;
            updateModal();
          },
          insertToken(target) {
            const input = document.getElementById("srcKeyValue");
            if (input) { input.value += `{${target.dataset.token}}`; input.focus(); }
          },
          saveSourceKey() {
            const input = document.getElementById("srcKeyValue");
            const value = input ? input.value.trim() : "";
            if (!value) { toast("Enter a value first"); return; }
            state.sourceKeyValues.push({ key: selected, value });
            updateModal();
          },
          removeSourceKey(target) {
            state.sourceKeyValues.splice(Number(target.dataset.index), 1);
            updateModal();
          },
          closeSourceKeys() {
            closeModal();
            ctx.rerender();
          },
        },
      });
    },

    async toggleAttr(el, store, ctx) {
      el.classList.toggle("on"); // optimistic, so the switch feels immediate
      await api.setAttribute(store.sel.wsId, {
        component: store.sel.component,
        attribute: el.dataset.attribute,
        field: el.dataset.field,
        value: el.dataset.value === "1",
      });
      await ctx.reload();
    },

    async addRules(el, store, ctx) {
      const workspace = store.activeWorkspace();
      const component = store.sel.component;
      const chosen = new Set();
      let available = [];

      // The server decides what fits: a common rule needs the right kind of
      // attribute, and a component rule needs the right component.
      try {
        available = (await api.availableRules(workspace.id, component)).rules;
      } catch (err) {
        ctx.toastError(err);
        return;
      }

      openModal({
        title: `Add rules — ${component}`,
        body: () => available.length
          ? `<p class="pick-intro">
               Rules that can be added to <b>${esc(component)}</b>. A
               <span class="tag">common</span> rule works on any component — its SQL is
               generated from this one's own attributes.
             </p>
             <div class="row-list" style="border:1px solid var(--border);border-radius:var(--radius-md);overflow:hidden;">
             ${available.map((rule) => `<label class="row-item" style="padding:12px 14px;cursor:pointer;">
               <div class="row-main">
                 <input type="checkbox" class="checkbox" style="margin-top:2px;" data-act="pick" data-id="${rule.id}">
                 <div>
                   <div class="row-title">${esc(rule.name)}
                     ${rule.scope === "common" ? '<span class="tag">common</span>' : ""}</div>
                   <div class="row-meta">${esc(rule.description || "No description")}</div>
                 </div>
               </div>
             </label>`).join("")}
             </div>`
          : `<div class="empty-note">Everything that fits ${esc(component)} is already applied here.</div>`,
        foot: () => available.length
          ? `<button class="btn" data-modal-close>Cancel</button>
             <button class="btn btn-primary" data-act="save">Add selected</button>`
          : `<button class="btn btn-primary" data-modal-close>Close</button>`,
        actions: {
          pick: (target) => {
            const id = Number(target.dataset.id);
            if (chosen.has(id)) chosen.delete(id); else chosen.add(id);
          },
          save: async () => {
            if (!chosen.size) { ctx.toast("Pick at least one rule"); return; }
            try {
              await api.attachRules(workspace.id, component, [...chosen]);
              closeModal();
              await ctx.reload();
              toast(`Added ${plural(chosen.size, "rule")}`);
            } catch (err) { ctx.toastError(err); }
          },
        },
      });
    },

    async toggleRule(el, store, ctx) {
      await api.toggleWorkspaceRule(store.sel.wsId, Number(el.dataset.id), store.sel.component, el.checked);
      await ctx.reload();
    },

    detachRule(el, store, ctx) {
      const rule = store.rules.find((r) => r.id === Number(el.dataset.id));
      confirmModal({
        title: "Remove rule",
        message: `Remove <b>${esc(rule.name)}</b> from this workspace? It stays in the library.`,
        confirmLabel: "Remove",
        danger: true,
        onConfirm: async () => {
          await api.detachRule(store.sel.wsId, rule.id, store.sel.component);
          await ctx.reload();
          toast("Rule removed");
        },
      });
    },

    inspectRule(el, store) {
      const id = Number(el.dataset.id);
      const applied = store
        .appliedRules(store.sel.wsId, store.sel.component)
        .find((a) => a.rule.id === id);
      const rule = applied ? applied.rule : store.rules.find((r) => r.id === id);
      // For a common rule this is the SQL generated for this component.
      const sql = applied ? applied.assignment.sql : rule.sql;
      openModal({
        title: rule.name,
        body: () => `${rule.description ? `<p class="pick-intro">${esc(rule.description)}</p>` : ""}
          <p class="pick-intro dim">Module ${esc(store.sel.module)} › Component ${esc(store.sel.component)}${
            rule.scope === "common" ? " — generated for this component" : ""}.</p>
          <div class="code-block">${esc(sql || "-- no SQL captured")}</div>`,
        foot: () => `<button class="btn btn-primary" data-modal-close>Close</button>`,
      });
    },

    async run(el, store, ctx) {
      const workspace = store.activeWorkspace();
      el.disabled = true;
      try {
        const run = await api.createRun({ workspaceId: workspace.id, component: store.sel.component });
        await ctx.reload();
        openModal({
          title: `Run #${run.id} — ${run.status}`,
          body: () => runDetail(run),
          foot: () => `<button class="btn btn-primary" data-modal-close>Close</button>`,
        });
      } catch (err) {
        ctx.toastError(err);
      } finally {
        el.disabled = false;
      }
    },

    inspectRun(el, store) { showRun(store, Number(el.dataset.id)); },
  },

  // Business objects open their own screen now (views/boScreen.js); no
  // right-click menu.
  contextActions: {},
};
