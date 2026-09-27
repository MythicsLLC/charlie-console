// BI Publisher reports, common to every pod: where each one lives in the BIP
// catalog, which parameters it's called with and how each value is supplied,
// the columns it returns, and a way to run it on any pod and see what comes
// back. Which pod a report runs on is never stored with it — the workspace
// journey uses the workspace's pod, and Run here asks.
//
// UI-only mockup, like the cloud upload queue: the catalog, parameter
// discovery and report runs are canned, and the library itself lives in
// module state in reportLibraryData.js (shared with the workspace journey's
// report mapping step) and resets on reload.

import { splitView, detailHead, facts, pick, chosen, dkPick } from "../views/dark/split.js";
import { esc, relTime, plural, byId } from "../util.js";
import { statePill } from "../ui/chips.js";
import { openModal, closeModal, updateModal, confirmModal, isModalOpen } from "../ui/modal.js";
import { toast } from "../ui/toast.js";
import { downloadDat } from "../hdl.js";
import {
  CATALOG, FORMATS, PARAM_TYPES, PARAM_SOURCES, BIP_SERVICE, COLUMN_TYPES,
  catalogReports, catalogReport, resolveValue, soapRequest, mockRows, inferColumn,
  reports, seedReports, saveReport, removeReport, fromCatalog, baseName,
  CATEGORIES, categoryOf, categoryLabel, typeLabel,
} from "../reportLibraryData.js";

const content = byId("content");

let filterText = "";
let categoryFilter = "all"; // "all" or a CATEGORIES id

// Parameter and column names alike: what BIP and the data model accept.
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const clone = (x) => JSON.parse(JSON.stringify(x));

// The pods a person may run a report on: administrators every pod, analysts
// only the pods they can load from, the same rule the Pods page uses.
const podsFor = (store) =>
  store.isAdmin ? store.pods : store.pods.filter((p) => store.session.loadPods.includes(p.id));

const lastRun = (report) => report.runs[0] || null;

function paramSummary(report) {
  if (!report.params.length) return `<span class="dim">None</span>`;
  const asked = report.params.filter((p) => p.source === "prompt").length;
  return `${report.params.length}${asked ? ` <span class="dim">· ${asked} asked at run time</span>` : ""}`;
}

function reportRow(report, store) {
  const run = lastRun(report);
  const admin = store.isAdmin;
  const search = [report.name, report.path, report.description, ...report.columns.map((c) => c.name)]
    .join(" ").toLowerCase();
  return `<tr data-search="${esc(search)}">
    <td><div class="rl-name">${esc(report.name)}</div><div class="rl-path mono">${esc(report.path)}</div></td>
    <td><span class="rl-type is-${categoryOf(report)}">${esc(typeLabel(report))}</span></td>
    <td>${paramSummary(report)}</td>
    <td>${report.columns.length || `<span class="dim">None</span>`}</td>
    <td><span class="badge">${esc(report.format)}</span></td>
    <td>${run
      ? `<a class="rl-run-link" data-act="history" data-id="${report.id}" title="See every run">${statePill(run.status)}
           <span class="dim">${esc(relTime(run.at))}</span></a>`
      : `<span class="dim">Never run</span>`}</td>
    <td class="right"><div class="rl-actions">
      <button class="btn btn-sm btn-primary" data-act="run" data-id="${report.id}">Run</button>
      ${admin ? `<button class="btn btn-sm" data-act="edit" data-id="${report.id}">Configure</button>
      <button class="btn btn-sm btn-danger" data-act="remove" data-id="${report.id}" aria-label="Delete ${esc(report.name)}">✕</button>` : ""}
    </div></td>
  </tr>`;
}

function applyFilter() {
  let shown = 0;
  content.querySelectorAll("tr[data-search]").forEach((row) => {
    const hit = row.dataset.search.includes(filterText);
    row.style.display = hit ? "" : "none";
    if (hit) shown++;
  });
  const empty = content.querySelector(".rl-no-match");
  if (empty) empty.style.display = shown || !content.querySelector("tr[data-search]") ? "none" : "";
}

// ---------------------------------------------------------------- editor --

const draftTabs = { details: "Details", params: "Parameters", columns: "Columns", request: "Request preview" };

function paramRow(param, i) {
  const f = (field) => `data-i="${i}" data-field="${field}"`;
  return `<tr>
    <td><input class="mono" ${f("name")} value="${esc(param.name)}" placeholder="P_NAME"></td>
    <td><input ${f("label")} value="${esc(param.label)}" placeholder="Label shown when asked"></td>
    <td><select ${f("type")} data-act="repaint">${PARAM_TYPES.map((t) =>
      `<option${t === param.type ? " selected" : ""}>${t}</option>`).join("")}</select>
      ${param.type === "List" ? `<input class="rl-options" ${f("options")} value="${esc((param.options || []).join(", "))}"
        placeholder="Options, comma-separated">` : ""}</td>
    <td><select ${f("source")} data-act="repaint">${Object.entries(PARAM_SOURCES).map(([id, label]) =>
      `<option value="${id}"${id === param.source ? " selected" : ""}>${label}</option>`).join("")}</select></td>
    <td><input ${f("value")} value="${esc(param.value)}"
      placeholder="${param.source === "sysdate" ? "SYSDATE-7" : param.source === "prompt" ? "Default (optional)" : "Value"}"></td>
    <td class="rl-center"><input type="checkbox" ${f("required")}${param.required ? " checked" : ""} aria-label="Required"></td>
    <td><button class="btn btn-sm" data-act="removeParam" data-i="${i}" aria-label="Remove ${esc(param.name)}">✕</button></td>
  </tr>`;
}

function columnRow(column, i) {
  const f = (field) => `data-col="${i}" data-field="${field}"`;
  return `<tr>
    <td><input class="mono" ${f("name")} value="${esc(column.name)}" placeholder="PERSON_NUMBER"></td>
    <td><input ${f("label")} value="${esc(column.label)}" placeholder="Defaults from the name"></td>
    <td><select ${f("type")}>${COLUMN_TYPES.map((t) =>
      `<option${t === column.type ? " selected" : ""}>${t}</option>`).join("")}</select></td>
    <td><button class="btn btn-sm" data-act="removeColumn" data-i="${i}" aria-label="Remove ${esc(column.name)}">✕</button></td>
  </tr>`;
}

function editorBody(store, draft, tab, fetchPodId) {
  const counts = { params: draft.params.length, columns: draft.columns.length };
  const tabs = `<div class="segmented" style="margin:0 0 18px;">${Object.entries(draftTabs).map(([id, label]) =>
    `<div class="seg-item${id === tab ? " active" : ""}" data-act="tab" data-tab="${id}">${label}${
      id in counts ? ` (${counts[id]})` : ""}</div>`).join("")}</div>`;

  if (tab === "details") {
    return tabs + `<div class="form-grid">
      <div class="form-field"><label for="rp_name">Report name</label>
        <input id="rp_name" data-field="name" value="${esc(draft.name)}" placeholder="Worker Delta Extract"></div>
      <div class="form-field"><label for="rp_category">Category</label>
        <select id="rp_category" data-field="category">${CATEGORIES.map((c) =>
          `<option value="${c.id}"${c.id === categoryOf(draft) ? " selected" : ""}>${c.label}</option>`).join("")}</select></div>
      <div class="form-field"><label for="rp_format">Output format</label>
        <select id="rp_format" data-field="format">${FORMATS.map((f) =>
          `<option${f === draft.format ? " selected" : ""}>${f}</option>`).join("")}</select></div>
      <div class="form-field full"><label for="rp_path">Report path in the BI catalog</label>
        <input id="rp_path" class="mono" data-field="path" value="${esc(draft.path)}"
          placeholder="/Custom/Charlie/HDL Validation/Worker Delta Extract.xdo">
        <span class="field-hint">The absolute path below <i>Shared Folders</i>, ending in <span class="mono">.xdo</span>.
          The same path is used on every pod; which pod a report runs on comes from the workspace using it.</span></div>
      <div class="form-field full"><label for="rp_fetchPod">Read parameters and columns from an instance</label>
        <div class="rl-inline">
          <select id="rp_fetchPod" data-act="fetchPod" style="flex:0 1 280px;">${store.pods.map((pod) =>
            `<option value="${pod.id}"${pod.id === fetchPodId ? " selected" : ""}>${esc(pod.name)} — ${esc(pod.env)}</option>`).join("")}</select>
          <button class="btn btn-sm" data-act="fetchParams"${store.pods.length ? "" : " disabled"}>Fetch parameters &amp; columns</button>
        </div>
        <span class="field-hint">Reads the report's data model on that pod and replaces the Parameters and Columns tabs.
          Nothing about the pod is saved with the report.</span></div>
      <div class="form-field full"><label for="rp_desc">Description</label>
        <textarea id="rp_desc" data-field="description" rows="2" placeholder="What this report is for">${esc(draft.description)}</textarea></div>
    </div>`;
  }

  if (tab === "params") {
    return tabs + `
      <div class="table-wrap rl-params"><table class="table">
        <thead><tr><th>Name</th><th>Label</th><th>Type</th><th>Value comes from</th><th>Value</th><th>Req.</th><th></th></tr></thead>
        <tbody>${draft.params.length
          ? draft.params.map(paramRow).join("")
          : `<tr><td colspan="7" class="empty-note">No parameters. The report runs with its data model defaults.</td></tr>`}</tbody>
      </table></div>
      <div class="rl-inline" style="margin-top:12px;">
        <button class="btn btn-sm" data-act="addParam">+ Add parameter</button>
        <span class="field-hint">Names must match the data model's parameter names exactly.
          A run-date value accepts <span class="mono">SYSDATE</span>, <span class="mono">SYSDATE-7</span>, <span class="mono">SYSDATE+1</span>.</span>
      </div>`;
  }

  if (tab === "columns") {
    return tabs + `
      <p class="pick-intro">The columns the report returns, in order. Report mapping matches these to attributes.</p>
      <div class="table-wrap rl-params rl-columns"><table class="table">
        <thead><tr><th>Column name</th><th>Display label</th><th>Type</th><th></th></tr></thead>
        <tbody>${draft.columns.length
          ? draft.columns.map(columnRow).join("")
          : `<tr><td colspan="4" class="empty-note">No columns yet. Add them here, or fetch them from an instance on the Details tab.</td></tr>`}</tbody>
      </table></div>
      <div class="rl-inline" style="margin-top:12px;">
        <button class="btn btn-sm" data-act="addColumn">+ Add column</button>
        <button class="btn btn-sm" data-act="pasteColumns">Paste names…</button>
        <span class="field-hint">Names must match the report's output exactly (the data model's element names).</span>
      </div>`;
  }

  const values = Object.fromEntries(draft.params.map((p) =>
    [p.name, p.source === "prompt" ? (p.value || "‹asked at run time›") : resolveValue(p)]));
  return tabs + `<p class="pick-intro">What ${esc(draft.name || "this report")} sends to
      <span class="mono">${esc(BIP_SERVICE)}</span> on each run, with today's values filled in.</p>
    <pre class="code-block rl-soap">${esc(soapRequest(draft, values))}</pre>`;
}

// Inputs are re-rendered on every repaint, so pull what's been typed into
// the draft first.
function readForm(draft) {
  byId("modalBody").querySelectorAll("[data-field]").forEach((el) => {
    const value = el.type === "checkbox" ? el.checked : el.value;
    const { i, col, field } = el.dataset;
    if (col !== undefined) draft.columns[col][field] = field === "name" ? value.trim() : value;
    else if (i === undefined) draft[field] = value;
    else if (field === "options") draft.params[i].options = value.split(",").map((s) => s.trim()).filter(Boolean);
    else draft.params[i][field] = typeof value === "string" && field === "name" ? value.trim() : value;
  });
}

function problems(draft) {
  const out = [];
  if (!draft.name.trim()) out.push("Give the report a name.");
  if (!/^\/.+\.xdo$/i.test(draft.path.trim())) out.push("The report path has to start with / and end in .xdo.");
  const names = draft.params.map((p) => p.name);
  draft.params.forEach((p, i) => {
    if (!FIELD_NAME.test(p.name)) out.push(`Parameter ${i + 1} needs a name made of letters, digits and _.`);
    else if (names.indexOf(p.name) !== i) out.push(`${p.name} is listed twice.`);
    if (p.required && p.source !== "prompt" && !String(p.value).trim()) out.push(`${p.name} is required, so it needs a value.`);
    if (p.type === "List" && !(p.options || []).length) out.push(`${p.name} is a list, so it needs options.`);
  });
  if (!draft.columns.length) out.push("Add the report's columns on the Columns tab.");
  const cols = draft.columns.map((c) => c.name);
  draft.columns.forEach((c, i) => {
    if (!FIELD_NAME.test(c.name)) out.push(`Column ${i + 1} needs a name made of letters, digits and _.`);
    else if (cols.indexOf(c.name) !== i) out.push(`Column ${c.name} is listed twice.`);
  });
  return out;
}

function openEditor(store, ctx, draft) {
  let tab = "details";
  let fetchPodId = store.pods.length ? store.pods[0].id : null;
  const isNew = draft.id == null;
  openModal({
    title: isNew ? "Add report" : `Configure ${draft.name}`,
    body: () => editorBody(store, draft, tab, fetchPodId),
    foot: () => `<button class="btn" data-modal-close>Cancel</button>
      <button class="btn btn-primary" data-act="save">${isNew ? "Add to library" : "Save"}</button>`,
    actions: {
      tab: (el) => { readForm(draft); tab = el.dataset.tab; updateModal(); },
      repaint: () => { readForm(draft); updateModal(); },
      addParam: () => {
        readForm(draft);
        draft.params.push({ name: "", label: "", type: "Text", source: "prompt", value: "", required: false });
        updateModal();
      },
      removeParam: (el) => { readForm(draft); draft.params.splice(Number(el.dataset.i), 1); updateModal(); },
      addColumn: () => {
        readForm(draft);
        draft.columns.push({ name: "", label: "", type: "Text" });
        updateModal();
      },
      removeColumn: (el) => { readForm(draft); draft.columns.splice(Number(el.dataset.i), 1); updateModal(); },
      // Several names at once — pasted from a report's header row, say.
      pasteColumns: () => {
        readForm(draft);
        const text = window.prompt("Paste column names, separated by commas, tabs or new lines:");
        if (!text) return;
        const have = new Set(draft.columns.map((c) => c.name));
        const added = text.split(/[,\t\n\r]+/).map((s) => s.trim()).filter((s) => s && !have.has(s));
        added.forEach((name) => { have.add(name); draft.columns.push(inferColumn(name)); });
        updateModal();
        toast(added.length ? `Added ${plural(added.length, "column")}.` : "Those columns are already listed.");
      },
      fetchPod: (el) => { readForm(draft); fetchPodId = Number(el.value); },
      fetchParams: (el) => {
        readForm(draft);
        const pod = store.pod(fetchPodId);
        el.disabled = true;
        el.textContent = "Fetching…";
        const title = byId("modalTitle").textContent;
        setTimeout(() => {
          // Bail if the editor was closed while this was "on the wire".
          if (!isModalOpen() || byId("modalTitle").textContent !== title) return;
          readForm(draft);
          const found = catalogReport(draft.path.trim());
          if (!found) {
            toast(`No report at ${draft.path || "that path"} on ${pod ? pod.name : "this pod"}.`, "error");
          } else {
            draft.params = clone(found.params);
            draft.columns = found.columns.map(inferColumn);
            if (!draft.name.trim()) draft.name = baseName(found.path);
            if (!draft.description.trim()) draft.description = found.description || "";
            toast(`Fetched ${plural(found.params.length, "parameter")} and ${plural(found.columns.length, "column")} from ${pod ? pod.name : "the pod"}.`, "success");
            tab = "params";
          }
          updateModal();
        }, 700);
      },
      save: () => {
        readForm(draft);
        const issues = problems(draft);
        if (issues.length) {
          toast(issues[0], "error");
          return;
        }
        draft.path = draft.path.trim();
        draft.columns.forEach((c) => { if (!c.label.trim()) c.label = inferColumn(c.name).label; });
        saveReport(draft);
        closeModal();
        ctx.rerender();
        toast(isNew ? `${draft.name} added to the library.` : `${draft.name} saved.`, "success");
      },
    },
  });
}

// --------------------------------------------------------- catalog browser --

function openBrowser(store, ctx) {
  const pods = store.pods;
  let podId = pods.length ? pods[0].id : null;
  const connected = new Set();
  const open = new Set(["/Shared Folders", "/Shared Folders/Custom", "/Shared Folders/Custom/Charlie", "/Shared Folders/Custom/Charlie/HDL Validation"]);
  let picked = null;

  const connect = () => {
    if (podId == null || connected.has(podId)) return;
    setTimeout(() => { connected.add(podId); updateModal(); }, 650);
  };

  const tree = (nodes, trail) => nodes.map((node) => {
    const key = `${trail}/${node.name}`;
    if (node.params) {
      const path = key.replace(/^\/Shared Folders/, "");
      const added = reports.some((r) => r.path === path);
      return `<div class="rl-tree-node rl-leaf${picked === path ? " active" : ""}" data-act="pick" data-path="${esc(path)}">
        <span class="rl-tree-icon">▤</span><span class="tree-node-label">${esc(node.name)}</span>
        ${added ? `<span class="rl-added" title="Already in the library">✓</span>` : ""}</div>`;
    }
    const isOpen = open.has(key);
    return `<div class="rl-tree-node" data-act="toggleFolder" data-key="${esc(key)}">
        <span class="rl-tree-icon">${isOpen ? "⌄" : "›"}</span><span class="tree-folder">▰</span>
        <span class="tree-node-label">${esc(node.name)}</span></div>
      ${isOpen ? `<div class="tree-indent">${tree(node.children || [], key)}</div>` : ""}`;
  }).join("");

  const detail = () => {
    const entry = picked && catalogReport(picked);
    if (!entry) return `<div class="empty-note">Pick a report to see its parameters.</div>`;
    const existing = reports.find((r) => r.path === entry.path);
    return `<div class="rl-name">${esc(baseName(entry.path))}</div>
      <div class="rl-path mono">${esc(entry.path)}</div>
      <p class="dim" style="margin:10px 0 14px;">${esc(entry.description || "")}</p>
      <h4 class="rl-sub">Parameters in the data model</h4>
      ${entry.params.length
        ? `<ul class="rl-param-list">${entry.params.map((p) => `<li>
            <span class="mono">${esc(p.name)}</span><span class="dim">${esc(p.type)}${p.required ? " · required" : ""}</span></li>`).join("")}</ul>`
        : `<p class="dim">None</p>`}
      <h4 class="rl-sub">Columns</h4>
      <div class="rl-cols">${entry.columns.map((c) => `<code>${esc(c)}</code>`).join("")}</div>
      <div style="margin-top:16px;">${existing
        ? `<button class="btn" data-act="openExisting" data-id="${existing.id}">Already in the library — configure</button>`
        : `<button class="btn btn-primary" data-act="add">Add to library…</button>`}</div>`;
  };

  connect();
  openModal({
    title: "Browse BI catalog",
    body: () => `
      <div class="form-field" style="margin-bottom:14px;"><label for="rb_pod">Browse the catalog on</label>
        <select id="rb_pod" data-act="pod">${pods.map((pod) =>
          `<option value="${pod.id}"${pod.id === podId ? " selected" : ""}>${esc(pod.name)} — ${esc(pod.url)}</option>`).join("")}</select></div>
      ${podId == null
        ? `<div class="empty-note">Add a pod first — the catalog is read from its instance.</div>`
        : !connected.has(podId)
          ? `<div class="empty-note">Connecting to ${esc(store.pod(podId).name)} and reading the catalog…</div>`
          : `<div class="rl-browser">
              <div class="rl-tree">${tree(CATALOG, "")}</div>
              <div class="rl-detail">${detail()}</div>
            </div>`}`,
    foot: () => `<span class="dim" style="margin-right:auto;font-size:12px;">${
      connected.has(podId) ? `${catalogReports().length} reports found` : ""}</span>
      <button class="btn" data-modal-close>Close</button>`,
    actions: {
      pod: (el) => { podId = Number(el.value); picked = null; connect(); updateModal(); },
      toggleFolder: (el) => {
        const key = el.dataset.key;
        if (open.has(key)) open.delete(key); else open.add(key);
        updateModal();
      },
      pick: (el) => { picked = el.dataset.path; updateModal(); },
      add: () => openEditor(store, ctx, fromCatalog(catalogReport(picked))),
      openExisting: (el) => openEditor(store, ctx, clone(reports.find((r) => r.id === Number(el.dataset.id)))),
    },
  });
}

// ------------------------------------------------------------------- run --

function runInput(param, value) {
  const id = `run_${param.name}`;
  if (param.source !== "prompt") {
    return `<input id="${id}" value="${esc(value)}" disabled>`;
  }
  if (param.type === "List") {
    return `<select id="${id}">${(param.options || []).map((o) =>
      `<option${o === value ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
  }
  const type = param.type === "Date" ? "date" : param.type === "Number" ? "number" : "text";
  return `<input id="${id}" type="${type}" value="${esc(value)}">`;
}

function openRun(store, ctx, report) {
  const title = `Run ${report.name}`;
  const pods = podsFor(store);
  let pod = pods[0] || null;
  const values = Object.fromEntries(report.params.map((p) =>
    [p.name, p.source === "sysdate" ? resolveValue(p) : p.value || ""]));
  let phase = "form";
  let showRequest = false;
  let result = null;

  const readValues = () => report.params.forEach((p) => {
    const el = byId(`run_${p.name}`);
    if (el && p.source === "prompt") values[p.name] = el.value.trim();
  });

  const form = () => `
    <div class="rl-run-head">
      <div class="rl-path mono">${esc(report.path)} · ${esc(report.format)}</div>
      <div class="form-field" style="margin-top:12px;"><label for="run_pod">Run on</label>
        ${pods.length
          ? `<select id="run_pod" data-act="runPod">${pods.map((p) =>
              `<option value="${p.id}"${pod && p.id === pod.id ? " selected" : ""}>${esc(p.name)} — ${esc(p.url)}</option>`).join("")}</select>`
          : `<div class="dim">No pods you can run on. Ask an administrator for access to one.</div>`}
      </div>
    </div>
    ${report.params.length
      ? `<div class="form-grid">${report.params.map((p) => `<div class="form-field">
          <label for="run_${esc(p.name)}">${esc(p.label || p.name)}${p.required ? " *" : ""}
            <span class="mono dim" style="font-weight:400;">${esc(p.name)}</span></label>
          ${runInput(p, values[p.name])}
          ${p.source !== "prompt" ? `<span class="field-hint">${esc(PARAM_SOURCES[p.source])}${
            p.source === "sysdate" ? ` (${esc(p.value || "SYSDATE")})` : ""}</span>` : ""}
        </div>`).join("")}</div>`
      : `<p class="dim">This report takes no parameters.</p>`}
    <a class="rl-toggle" data-act="toggleRequest">${showRequest ? "Hide" : "Show"} the request sent to BI Publisher</a>
    ${showRequest ? `<pre class="code-block rl-soap">${esc(soapRequest(report, values))}</pre>` : ""}`;

  const done = () => {
    if (result.status === "Failed") {
      return `<div class="jr-blocked"><b>The report failed on ${esc(pod ? pod.name : "the pod")}.</b>
        <div class="mono" style="margin-top:8px;font-size:12px;">${esc(result.message)}</div></div>`;
    }
    const preview = mockRows(report.columns, Math.min(result.rows, 8), report.id);
    return `<div class="rl-result-head">${statePill("Succeeded")}
        <span><b>${result.rows}</b> rows · ${esc(report.format)} · on ${esc(result.pod)} · ${esc(result.ms)} ms</span></div>
      <div class="table-wrap rl-preview"><table class="table">
        <thead><tr>${report.columns.map((c) => `<th title="${esc(c.name)}">${esc(c.label || c.name)}</th>`).join("")}</tr></thead>
        <tbody>${preview.map((row) => `<tr>${report.columns.map((c) => `<td>${esc(row[c.name])}</td>`).join("")}</tr>`).join("")}</tbody>
      </table></div>
      ${result.rows > preview.length ? `<p class="dim" style="font-size:12px;">First ${preview.length} of ${result.rows} rows.</p>` : ""}`;
  };

  openModal({
    title,
    body: () => phase === "form" ? form()
      : phase === "running" ? `<div class="empty-note">Running on ${esc(pod ? pod.name : "the pod")}…</div>`
      : done(),
    foot: () => phase === "done"
      ? `${result.status === "Succeeded" ? `<button class="btn" style="margin-right:auto;" data-act="download">Download .${esc(report.format.toLowerCase())}</button>` : ""}
         <button class="btn" data-act="again">Change parameters</button>
         <button class="btn btn-primary" data-modal-close>Close</button>`
      : `<button class="btn" data-modal-close>Cancel</button>
         <button class="btn btn-primary" data-act="go"${phase === "running" || !pod ? " disabled" : ""}>Run report</button>`,
    actions: {
      runPod: (el) => { readValues(); pod = pods.find((p) => p.id === Number(el.value)) || null; },
      toggleRequest: () => { readValues(); showRequest = !showRequest; updateModal(); },
      again: () => { phase = "form"; updateModal(); },
      go: () => {
        readValues();
        const missing = report.params.find((p) => p.required && !String(values[p.name]).trim());
        if (missing) {
          toast(`${missing.label || missing.name} is required.`, "error");
          return;
        }
        phase = "running";
        updateModal();
        const started = Date.now();
        setTimeout(() => {
          const bad = report.params.find((p) => p.type === "Number" && values[p.name] && Number.isNaN(Number(values[p.name])));
          result = {
            at: new Date().toISOString(),
            by: store.session.username,
            pod: pod.name,
            values: { ...values },
            status: bad ? "Failed" : "Succeeded",
            rows: bad ? 0 : 12 + ((report.id * 37 + report.runs.length * 11) % 180),
            ms: Date.now() - started,
            message: bad ? `oracle.xdo.servlet.data.DataException: ${bad.name} expects a number` : "",
          };
          report.runs.unshift(result);
          phase = "done";
          ctx.rerender();
          // The person may have closed this and opened something else meanwhile.
          if (isModalOpen() && byId("modalTitle").textContent === title) updateModal();
          toast(`${report.name}: ${result.status === "Failed" ? "failed" : `${result.rows} rows`}.`,
            result.status === "Failed" ? "error" : "success");
        }, 1100);
      },
      download: () => {
        const rows = mockRows(report.columns, result.rows, report.id);
        const text = [report.columns.map((c) => c.name).join(","),
          ...rows.map((row) => report.columns.map((c) => `"${String(row[c.name]).replace(/"/g, '""')}"`).join(","))].join("\n");
        downloadDat(`${report.name.replace(/\s+/g, "_")}.${report.format === "CSV" ? "csv" : report.format.toLowerCase()}`, text);
      },
    },
  });
}

function openHistory(store, report) {
  openModal({
    title: `Runs — ${report.name}`,
    body: () => report.runs.length
      ? `<div class="table-wrap"><table class="table">
          <thead><tr><th>When</th><th>Pod</th><th>Result</th><th>Rows</th><th>By</th><th>Parameters</th></tr></thead>
          <tbody>${report.runs.map((run) => `<tr>
            <td class="dim">${esc(relTime(run.at))}</td>
            <td><span class="pod-chip">${esc(run.pod || "—")}</span></td>
            <td>${statePill(run.status)}</td>
            <td class="num">${run.rows}</td>
            <td>${esc(run.by)}</td>
            <td class="mono rl-values">${Object.entries(run.values).map(([k, v]) => `${esc(k)}=${esc(v || "∅")}`).join("<br>") || "—"}
              ${run.message ? `<div class="bad-text">${esc(run.message)}</div>` : ""}</td>
          </tr>`).join("")}</tbody></table></div>`
      : `<div class="empty-note">Not run yet.</div>`,
    foot: () => `<button class="btn btn-primary" data-modal-close>Close</button>`,
  });
}

// ------------------------------------------------------------------ page --

// ------------------------------------------------------ dark: list + detail
function renderDark(store) {
  seedReports(store);
  const admin = store.isAdmin;
  const report = pick(reports, chosen("reportLibrary"));
  const itemFor = (r) => {
    const run = lastRun(r);
    const search = [r.name, r.path, r.description, ...r.columns.map((c) => c.name)].join(" ").toLowerCase();
    return {
      act: "dkPick", data: { page: "reportLibrary", id: r.id, search }, active: report && r.id === report.id,
      dot: run ? (run.status === "Failed" ? "bad" : "ok") : "",
      title: esc(r.name), sub: esc(r.format), meta: run ? esc(relTime(run.at)) : "",
    };
  };
  const groups = CATEGORIES.map((c) => ({ label: c.label, items: reports.filter((r) => categoryOf(r) === c.id).map(itemFor) }));
  let detail = `<div class="dk-empty">${admin ? "Browse the BI catalog to add a report." : "No reports have been set up yet."}</div>`;
  if (report) {
    const runs = report.runs.slice(0, 5);
    detail = `${detailHead({
        kicker: `${esc(categoryLabel(categoryOf(report)))} · ${esc(report.format)}`,
        title: esc(report.name),
        sub: `<span class="mono">${esc(report.path)}</span>`,
        actions: `<button class="btn btn-primary" data-act="run" data-id="${report.id}">Run report</button>
          ${admin ? `<button class="btn" data-act="edit" data-id="${report.id}">Configure</button>` : ""}`,
      })}
      ${report.description ? `<p class="dk-lede">${esc(report.description)}</p>` : ""}
      <section class="dk-card"><h3 class="dk-section-title">Parameters</h3>
        ${report.params.length
          ? `<table class="table dk-table"><thead><tr><th>Name</th><th>Label</th><th>Type</th><th>Value</th></tr></thead><tbody>
              ${report.params.map((p) => `<tr><td class="mono">${esc(p.name)}</td><td>${esc(p.label || "")}</td>
                <td class="dim">${esc(p.type)}</td><td>${p.source === "prompt" ? `<span class="dim">Asked at run time</span>`
                  : `<span class="mono">${esc(p.value || "")}</span>`}</td></tr>`).join("")}
            </tbody></table>`
          : `<div class="dk-empty">This report takes no parameters.</div>`}
      </section>
      <section class="dk-card"><h3 class="dk-section-title">Columns</h3>
        ${report.columns.length
          ? `<div class="dk-chips">${report.columns.map((c) => `<span class="chip" title="${esc(c.label || c.name)}">${esc(c.name)}</span>`).join("")}</div>`
          : `<div class="dk-empty">No columns configured.</div>`}
      </section>
      <section class="dk-card"><div class="dk-card-head"><h3 class="dk-section-title">Recent runs</h3>
          ${report.runs.length ? `<button class="btn btn-sm" data-act="history" data-id="${report.id}">All runs</button>` : ""}</div>
        ${runs.length
          ? `<ul class="dk-runs">${runs.map((run) => `<li class="dk-run">
              <span class="dk-dot ${run.status === "Failed" ? "bad" : "ok"}"></span>
              <span class="dk-run-text"><b>${esc(run.status)}</b><span class="dim">${esc(run.pod || "")}</span></span>
              <span class="dim">${esc(relTime(run.at))}</span></li>`).join("")}</ul>`
          : `<div class="dk-empty">Never run.</div>`}
      </section>
      ${admin ? `<div class="dk-actions-row"><button class="btn btn-danger" data-act="remove" data-id="${report.id}">Remove from library</button></div>` : ""}`;
  }
  return splitView({
    title: "Report Library",
    intro: "BI Publisher reports, shared by every pod.",
    tools: admin ? `<button class="btn btn-sm" data-act="addManual">Add by path</button>
      <button class="btn btn-sm btn-primary" data-act="browse">Browse</button>` : "",
    filter: `<input id="dkReportSearch" type="search" placeholder="Filter by name, path or column" aria-label="Filter reports">`,
    groups,
    empty: admin ? "No reports yet." : "No reports have been set up yet.",
    detail,
  });
}

function mountDark() {
  const input = content.querySelector("#dkReportSearch");
  if (!input) return;
  input.value = filterText;
  const apply = () => {
    content.querySelectorAll(".dk-row[data-search]").forEach((row) => {
      row.style.display = row.dataset.search.includes(filterText) ? "" : "none";
    });
  };
  input.oninput = () => { filterText = input.value.trim().toLowerCase(); apply(); };
  apply();
}

export default {
  id: "reportLibrary",
  icon: "▤",
  group: "Libraries",
  roles: ["admin", "analyst"],
  label: () => "Report Library",
  crumb: () => ["Report Library"],
  renderDark,
  mountDark,

  render(store) {
    seedReports(store);
    const admin = store.isAdmin;
    const list = reports;
    // One table for every report; the category tabs just narrow it.
    const shown = categoryFilter === "all" ? list : list.filter((r) => categoryOf(r) === categoryFilter);
    const runs = list.flatMap((r) => r.runs);
    return `
      <div class="page-header">
        <div><h1>Report Library</h1>
          <p>BI Publisher reports, shared by every pod.</p></div>
        ${admin ? `<div class="page-actions">
          <button class="btn" data-act="addManual">+ Add by path</button>
          <button class="btn btn-primary" data-act="browse">Browse BI catalog</button>
        </div>` : ""}
      </div>
      <div class="stat-grid">
        <div class="stat-card"><h3>Reports</h3><div class="val">${list.length}</div></div>
        <div class="stat-card"><h3>Parameters</h3><div class="val">${list.reduce((n, r) => n + r.params.length, 0)}</div></div>
        <div class="stat-card"><h3>Runs</h3><div class="val">${runs.length}</div></div>
        <div class="stat-card"><h3>Failed runs</h3><div class="val">${runs.filter((r) => r.status === "Failed").length}</div></div>
      </div>
      <div class="cloud-toolbar">
        <input id="reportSearch" placeholder="Filter by name, path or column…">
        <div class="view-toggle rl-cats" role="group" aria-label="Category">
          ${[{ id: "all", label: "All" }, ...CATEGORIES].map((c) => {
            const n = c.id === "all" ? list.length : list.filter((r) => categoryOf(r) === c.id).length;
            return `<button class="view-opt${categoryFilter === c.id ? " active" : ""}" data-act="setCategory"
              data-category="${c.id}" aria-pressed="${categoryFilter === c.id}">${c.label} <span class="rl-cat-n">${n}</span></button>`;
          }).join("")}
        </div>
      </div>
      <div class="panel"><div class="table-wrap"><table class="table">
        <thead><tr><th>Report</th><th>Type</th><th>Parameters</th><th>Columns</th><th>Format</th><th>Last run</th><th></th></tr></thead>
        <tbody>
          ${shown.length
            ? shown.map((r) => reportRow(r, store)).join("")
              + `<tr class="rl-no-match" style="display:none;"><td colspan="7" class="empty-note">No reports match that filter.</td></tr>`
            : `<tr><td colspan="7" class="empty-note">${list.length
                ? `No ${esc(categoryLabel(categoryFilter).toLowerCase())} reports yet.${admin ? " Browse the BI catalog to add one." : ""}`
                : admin ? "No reports yet. Browse the BI catalog to add one." : "No reports have been set up yet."}</td></tr>`}
        </tbody>
      </table></div>
      <div class="tab-note">Mockup: the catalog, parameter lookup and report runs are simulated, and the library resets on reload.</div>
      </div>`;
  },

  mount() {
    const input = content.querySelector("#reportSearch");
    if (!input) return;
    input.value = filterText;
    input.oninput = () => {
      filterText = input.value.trim().toLowerCase();
      applyFilter();
    };
    applyFilter();
  },

  actions: {
    dkPick,
    browse: (el, store, ctx) => openBrowser(store, ctx),
    addManual: (el, store, ctx) => openEditor(store, ctx, {
      id: null, name: "", description: "", path: "", category: "validation", format: "CSV", params: [], columns: [], runs: [],
    }),
    setCategory(el, store, ctx) {
      categoryFilter = el.dataset.category;
      ctx.rerender();
    },
    edit: (el, store, ctx) => openEditor(store, ctx, clone(reports.find((r) => r.id === Number(el.dataset.id)))),
    run: (el, store, ctx) => openRun(store, ctx, reports.find((r) => r.id === Number(el.dataset.id))),
    history: (el, store) => openHistory(store, reports.find((r) => r.id === Number(el.dataset.id))),
    remove(el, store, ctx) {
      const report = reports.find((r) => r.id === Number(el.dataset.id));
      confirmModal({
        title: "Remove report",
        message: `Remove <b>${esc(report.name)}</b> from the library? The report itself stays on the instance.`,
        confirmLabel: "Remove",
        danger: true,
        onConfirm: () => {
          removeReport(report);
          ctx.rerender();
          toast(`${report.name} removed from the library.`);
        },
      });
    },
  },
};
