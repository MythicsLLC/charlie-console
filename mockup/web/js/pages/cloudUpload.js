// Audit: every push of a business object's .dat into a pod's cloud
// instance — who sent what, where, when, how long it took and what the
// instance did with it — plus the DAT files waiting to be pushed.
//
// Uploads live on the server (server/uploads.py), so the audit is complete
// across reloads and people; the summaries arrive with the rest of the state
// (store.data.uploads) and one upload's full detail — each step and every call
// made to the instance — comes from GET /api/uploads/{id}, polled while it
// runs. Pushing happens from a business object's "Push to cloud" card or from
// a waiting file here; both open the same dialog (views/pushStatus.js).

import { splitView, detailHead, chosen, dkPick } from "../views/dark/split.js";
import { esc, plural, relTime, byId } from "../util.js";
import { api } from "../api.js";
import { statePill } from "../ui/chips.js";
import { queueJobs } from "../hdl.js";
import { formatStamp } from "../queueView.js";
import {
  statusPanel, openUploadDialog, openPushDialog, duration, resultLine,
} from "../views/pushStatus.js";

const content = byId("content");

const STATUS_FILTERS = [
  ["all", "All"],
  ["In progress", "In progress"],
  ["Succeeded", "Succeeded"],
  ["Completed with errors", "With errors"],
  ["Failed", "Failed"],
];

let filterText = "";
let statusFilter = "all";
let refreshTimer = null;
let detailTimer = null;

const uploadsOf = (store) => store.data.uploads || [];
const isRunning = (u) => u.status === "In progress";

/** DAT files created but not pushed yet, with where they'd go. */
function waitingFiles(store) {
  return queueJobs().map((job) => {
    const [wsId, module, ...rest] = job.key.split(":");
    const bo = rest.join(":");
    const workspace = store.workspace(Number(wsId));
    if (!workspace || !workspace.structure[module] || !workspace.structure[module][bo]) return null;
    const components = job.components || workspace.structure[module][bo];
    return { job, workspace, module, bo, components, pod: store.podOf(workspace) };
  }).filter(Boolean).reverse();
}

const searchText = (u) => [u.fileName, u.name, u.bo, u.module, u.workspaceName, u.podName, u.startedBy,
  u.requestId || "", u.status].join(" ").toLowerCase();

function shown(store) {
  return uploadsOf(store).filter((u) => statusFilter === "all" || u.status === statusFilter);
}

// While anything is running, refresh the summaries every few seconds so the
// audit (and its counts) move on their own.
function scheduleRefresh(store, ctx) {
  clearTimeout(refreshTimer);
  if (!uploadsOf(store).some(isRunning)) return;
  refreshTimer = setTimeout(async () => {
    if (!location.hash.startsWith("#/cloudUpload")) return;
    try {
      store.data.uploads = await api.listUploads();
      ctx.rerender();
    } catch (err) {
      scheduleRefresh(store, ctx);
    }
  }, 3000);
}

function applySearch(selector) {
  let visible = 0;
  content.querySelectorAll(selector).forEach((row) => {
    const hit = row.dataset.search.includes(filterText);
    row.style.display = hit ? "" : "none";
    if (hit) visible++;
  });
  const none = content.querySelector(".audit-no-match");
  if (none) none.style.display = visible || !content.querySelector(selector) ? "none" : "";
}

function waitingPanel(store) {
  const files = waitingFiles(store);
  if (!files.length) return "";
  return `<div class="panel audit-waiting">
    <div class="panel-header"><div><h2>Ready to push</h2>
      <p>DAT files created from a business object's validated components, not pushed yet.</p></div>
      <span class="badge">${files.length} waiting</span></div>
    <div class="row-list">${files.map((f) => `<div class="row-item">
      <div class="row-main"><div>
        <div class="row-title"><span class="mono">${esc(f.job.name.replace(/\s+/g, "_"))}.dat</span>
          <span class="pill accent"><span class="pill-dot"></span>Ready to push</span></div>
        <div class="row-meta">${esc(f.module)} › ${esc(f.bo)} · ${esc(f.workspace.name)} → ${esc(f.pod ? f.pod.name : "no pod")} ·
          ${plural(f.components.length, "component")} · created ${esc(relTime(new Date(f.job.queuedAt).toISOString()))}</div>
      </div></div>
      <div class="row-actions"><button class="btn btn-sm btn-primary" data-act="pushWaiting" data-ws="${f.workspace.id}"
        data-module="${esc(f.module)}" data-bo="${esc(f.bo)}">Push…</button></div>
    </div>`).join("")}</div>
  </div>`;
}

function auditRow(u) {
  return `<tr class="audit-row" data-search="${esc(searchText(u))}" data-act="openUpload" data-id="${u.id}" tabindex="0">
    <td><div class="mono audit-file">${esc(u.fileName)}</div><div class="dim audit-id">#${u.id}${u.requestId ? ` · Request ${esc(u.requestId)}` : ""}</div></td>
    <td><div>${esc(u.bo)}</div><div class="dim">${esc(u.module)}</div></td>
    <td>${esc(u.workspaceName)}</td>
    <td><span class="pod-chip">${esc(u.podName)}</span></td>
    <td>${esc(u.startedBy)}</td>
    <td><div class="mono job-stamp">${esc(formatStamp(Date.parse(u.startedAt)))}</div><div class="dim job-rel">${esc(relTime(u.startedAt))}</div></td>
    <td class="dim">${esc(duration(u.durationSeconds))}</td>
    <td>${statePill(u.status)}<div class="dim audit-result">${esc(resultLine(u))}</div></td>
    <td class="audit-chev" aria-hidden="true">›</td>
  </tr>`;
}

// ------------------------------------------------------------ dark layout
function darkDetailFor(store, id) {
  if (String(id).startsWith("j:")) {
    const f = waitingFiles(store).find((x) => `j:${x.job.id}` === id);
    if (!f) return `<div class="dk-empty">That file has been pushed or removed.</div>`;
    return `${detailHead({
        kicker: "Ready to push",
        title: `<span class="mono">${esc(f.job.name.replace(/\s+/g, "_"))}.dat</span>`,
        sub: `${esc(f.module)} › ${esc(f.bo)} · ${esc(f.workspace.name)} → ${esc(f.pod ? f.pod.name : "no pod")}`,
        actions: `<button class="btn btn-primary" data-act="pushWaiting" data-ws="${f.workspace.id}"
          data-module="${esc(f.module)}" data-bo="${esc(f.bo)}">Push…</button>`,
      })}
      <section class="dk-card"><h3 class="dk-section-title">Components in this file</h3>
        <div class="dk-chips">${f.components.map((c) => `<span class="chip">${esc(c)}</span>`).join("")}</div></section>`;
  }
  const u = uploadsOf(store).find((x) => `u:${x.id}` === id);
  if (!u) return `<div class="dk-empty">Pick an upload.</div>`;
  return `<div id="auditDetail" data-id="${u.id}">${detailHead({
      kicker: `Upload #${u.id}`, title: esc(u.fileName),
      sub: `${esc(u.module)} › ${esc(u.bo)} · ${esc(u.workspaceName)} → ${esc(u.podName)}`,
    })}<div class="push-loading">Asking the server for the latest status…</div></div>`;
}

function renderDark(store) {
  const uploads = uploadsOf(store);
  const files = waitingFiles(store);
  const keys = [...files.map((f) => `j:${f.job.id}`), ...uploads.map((u) => `u:${u.id}`)];
  const want = chosen("cloudUpload");
  const current = keys.includes(want) ? want : (uploads.find(isRunning) ? `u:${uploads.find(isRunning).id}` : keys[0]);
  const uploadItem = (u) => ({
    act: "dkPick", data: { page: "cloudUpload", id: `u:${u.id}`, search: searchText(u) },
    active: current === `u:${u.id}`,
    dot: isRunning(u) ? "warn" : u.status === "Succeeded" ? "ok" : "bad",
    title: `<span class="mono">${esc(u.fileName)}</span>`,
    sub: `${esc(u.podName)} · ${esc(u.startedBy)} · ${esc(relTime(u.startedAt))}`,
    meta: esc(isRunning(u) ? u.phase : u.status === "Succeeded" ? `${u.counts.loaded}` : u.status === "Failed" ? "Failed" : `${u.counts.errors} err`),
  });
  return splitView({
    title: "Audit",
    intro: "Every push to a pod, and how it went.",
    filter: `<input id="auditSearch" type="search" placeholder="Filter by file, business object, pod, person" aria-label="Filter uploads">`,
    groups: [
      { label: "Ready to push", items: files.map((f) => ({
        act: "dkPick", data: { page: "cloudUpload", id: `j:${f.job.id}`, search: `${f.job.name} ${f.bo} ${f.module}`.toLowerCase() },
        active: current === `j:${f.job.id}`, dot: "warn",
        title: `<span class="mono">${esc(f.job.name.replace(/\s+/g, "_"))}.dat</span>`,
        sub: `${esc(f.bo)} → ${esc(f.pod ? f.pod.name : "no pod")}`,
      })) },
      { label: "In progress", items: uploads.filter(isRunning).map(uploadItem) },
      { label: "History", items: uploads.filter((u) => !isRunning(u)).map(uploadItem) },
    ],
    empty: "No uploads yet. Create a DAT file on a business object's screen, then push it.",
    detail: current ? darkDetailFor(store, current) : `<div class="dk-empty">No uploads yet.</div>`,
  });
}

function mountDark(el, store, ctx) {
  clearTimeout(detailTimer);
  const input = content.querySelector("#auditSearch");
  if (input) {
    input.value = filterText;
    input.oninput = () => { filterText = input.value.trim().toLowerCase(); applySearch(".dk-row[data-search]"); };
    applySearch(".dk-row[data-search]");
  }
  scheduleRefresh(store, ctx);
  const box = content.querySelector("#auditDetail");
  if (!box) return;
  const id = Number(box.dataset.id);
  const paint = async () => {
    try {
      const upload = await api.getUpload(id);
      const live = content.querySelector(`#auditDetail[data-id="${id}"]`);
      if (!live) return; // moved on
      live.innerHTML = `${detailHead({
          kicker: `Upload #${upload.id} · ${esc(upload.module)} › ${esc(upload.bo)}`, title: esc(upload.fileName),
          sub: `${esc(upload.workspaceName)} → ${esc(upload.podName)} · pushed by ${esc(upload.startedBy)}
            ${esc(relTime(upload.startedAt))} · ${isRunning(upload) ? "running" : "took"} ${esc(duration(upload.durationSeconds))}`,
          actions: statePill(upload.status),
        })}${statusPanel(upload)}`;
      if (isRunning(upload)) detailTimer = setTimeout(paint, 2000);
    } catch (err) {
      detailTimer = setTimeout(paint, 4000);
    }
  };
  paint();
}

// ------------------------------------------------------------------ page
const page = {
  id: "cloudUpload",
  icon: "☁",
  group: "Workspace",
  roles: ["admin", "analyst"],
  label: () => "Audit",
  crumb: () => ["Audit"],
  renderDark,
  mountDark,

  render(store) {
    const uploads = uploadsOf(store);
    const list = shown(store);
    const count = (status) => uploads.filter((u) => u.status === status).length;
    return `
      <div class="page-header">
        <div><h1>Audit</h1>
          <p>Every push to a pod, and how it went.</p></div>
      </div>

      <div class="stat-grid">
        <div class="stat-card"><h3>Pushes</h3><div class="val">${uploads.length}</div>
          ${count("In progress") ? `<div class="sub">${count("In progress")} in progress</div>` : ""}</div>
        <div class="stat-card"><h3>Succeeded</h3><div class="val">${count("Succeeded")}</div></div>
        <div class="stat-card"><h3>With errors</h3><div class="val">${count("Completed with errors")}</div></div>
        <div class="stat-card"><h3>Failed</h3><div class="val">${count("Failed")}</div></div>
      </div>

      ${waitingPanel(store)}

      <div class="cloud-toolbar">
        <input id="auditSearch" placeholder="Filter by file, business object, pod, person or request ID…">
        <div class="view-toggle" role="group" aria-label="Status">
          ${STATUS_FILTERS.map(([id, label]) => `<button class="view-opt${statusFilter === id ? " active" : ""}"
            data-act="filterStatus" data-status="${esc(id)}" aria-pressed="${statusFilter === id}">${label}</button>`).join("")}
        </div>
      </div>

      <div class="panel"><div class="table-wrap"><table class="table audit-table">
        <thead><tr><th>File</th><th>Business object</th><th>Workspace</th><th>Pod</th><th>Pushed by</th>
          <th>Started</th><th>Took</th><th>Result</th><th></th></tr></thead>
        <tbody>
          ${list.length
            ? list.map(auditRow).join("")
              + `<tr class="audit-no-match" style="display:none;"><td colspan="9" class="empty-note">No uploads match that filter.</td></tr>`
            : `<tr><td colspan="9" class="empty-note">${uploads.length
                ? "No uploads with that status."
                : "Nothing has been pushed yet. Create a DAT file on a business object's screen, then push it from its Push to cloud card."}</td></tr>`}
        </tbody>
      </table></div></div>`;
  },

  mount(el, store, ctx) {
    clearTimeout(detailTimer);
    const input = content.querySelector("#auditSearch");
    if (input) {
      input.value = filterText;
      input.oninput = () => { filterText = input.value.trim().toLowerCase(); applySearch("tr.audit-row"); };
      applySearch("tr.audit-row");
    }
    scheduleRefresh(store, ctx);
  },

  actions: {
    dkPick,
    filterStatus(el, store, ctx) {
      statusFilter = el.dataset.status;
      ctx.rerender();
    },
    openUpload(el, store, ctx) {
      openUploadDialog(store, ctx, Number(el.dataset.id));
    },
    pushWaiting(el, store, ctx) {
      openPushDialog(store, ctx, Number(el.dataset.ws), el.dataset.module, el.dataset.bo);
    },
  },
};

export default page;
