// Logs: every call Charlie has made to a pod's instance while pushing a DAT
// file — upload to UCM, submit the data set, and each status poll — with what
// the instance answered. One place for all of them, newest first; the push
// dialogs show only the steps. `#/logs/12` opens filtered to upload 12.
//
// The calls come from GET /api/logs (server/api.py list_logs), refreshed
// every few seconds while a push is running.

import { esc, byId, plural } from "../util.js";
import { api } from "../api.js";
import { formatStamp } from "../queueView.js";
import { openUploadDialog } from "../views/pushStatus.js";

const content = byId("content");
const HCM_PREFIX = "/hcmRestApi/resources/11.13.18.05";

let logs = null;       // last fetched list, newest first
let fetchedAt = 0;
let loading = false;
let refreshTimer = null;
let filterText = "";
let method = "all";    // all | POST | GET
let errorsOnly = false;

const anyRunning = (store) => (store.data.uploads || []).some((u) => u.status === "In progress");

async function load(ctx) {
  if (loading) return;
  loading = true;
  try {
    logs = await api.getLogs();
  } catch (err) {
    ctx.toastError(err);
    logs = logs || [];
  } finally {
    // Even a failed fetch counts, so an error can't turn into a retry loop.
    fetchedAt = Date.now();
    loading = false;
  }
  if (location.hash.startsWith("#/logs")) ctx.rerender();
}

function shownLogs(store) {
  const uploadId = Number(store.route.param) || null;
  return (logs || []).filter((c) =>
    (!uploadId || c.uploadId === uploadId)
    && (method === "all" || c.method === method)
    && (!errorsOnly || (c.status != null && c.status >= 400)));
}

function row(c) {
  const search = [c.fileName, c.podName, c.bo, c.workspaceName, c.method, c.path, c.summary, String(c.status)]
    .join(" ").toLowerCase();
  return `<tr class="log-row" data-search="${esc(search)}" data-act="openUpload" data-id="${c.uploadId}" tabindex="0">
    <td class="mono log-time">${esc(formatStamp(Date.parse(c.at)))}</td>
    <td><div class="mono log-file">${esc(c.fileName)}</div><div class="dim log-sub">#${c.uploadId} · ${esc(c.bo)}</div></td>
    <td><span class="pod-chip">${esc(c.podName)}</span></td>
    <td><span class="log-method is-${c.method.toLowerCase()}">${c.method}</span></td>
    <td class="mono log-path" title="${esc(c.path)}">${esc(c.path.replace(HCM_PREFIX, ""))}</td>
    <td><span class="log-status${c.status == null ? " is-pending" : c.status >= 400 ? " is-bad" : " is-ok"}">${c.status ?? "…"}</span></td>
    <td class="log-summary">${esc(c.summary)}</td>
  </tr>`;
}

function applySearch() {
  let visible = 0;
  content.querySelectorAll("tr.log-row").forEach((tr) => {
    const hit = tr.dataset.search.includes(filterText);
    tr.style.display = hit ? "" : "none";
    if (hit) visible++;
  });
  const none = content.querySelector(".log-no-match");
  if (none) none.style.display = visible || !content.querySelector("tr.log-row") ? "none" : "";
}

function render(store) {
  const uploadId = Number(store.route.param) || null;
  const list = shownLogs(store);
  const errors = (logs || []).filter((c) => c.status >= 400).length;
  return `
    <div class="page-header">
      <div><h1>Logs</h1><p>Every call made to your pods' instances.</p></div>
    </div>

    <div class="cloud-toolbar">
      <input id="logSearch" placeholder="Filter by file, pod, endpoint or response…">
      <div class="view-toggle" role="group" aria-label="Method">
        ${["all", "POST", "GET"].map((m) => `<button class="view-opt${method === m ? " active" : ""}" data-act="setMethod"
          data-method="${m}" aria-pressed="${method === m}">${m === "all" ? "All calls" : m}</button>`).join("")}
      </div>
      <button class="view-opt log-errors${errorsOnly ? " active" : ""}" data-act="toggleErrors" aria-pressed="${errorsOnly}">
        Errors only${errors ? ` <span class="log-count">${errors}</span>` : ""}</button>
      ${uploadId ? `<a class="log-scope" href="#/logs" title="Show every upload">Upload #${uploadId} <span aria-hidden="true">✕</span></a>` : ""}
      ${anyRunning(store) ? `<span class="push-live"><span class="push-dot"></span>Live</span>` : ""}
    </div>

    <div class="panel"><div class="table-wrap"><table class="table log-table">
      <thead><tr><th>Time</th><th>Upload</th><th>Pod</th><th>Method</th><th>Endpoint</th><th>Status</th><th>Response</th></tr></thead>
      <tbody>
        ${logs === null
          ? `<tr><td colspan="7" class="empty-note">Loading the logs…</td></tr>`
          : list.length
            ? list.map(row).join("")
              + `<tr class="log-no-match" style="display:none;"><td colspan="7" class="empty-note">No calls match that filter.</td></tr>`
            : `<tr><td colspan="7" class="empty-note">${(logs || []).length
                ? "No calls match these filters."
                : "No calls yet. They appear here as soon as a DAT file is pushed."}</td></tr>`}
      </tbody>
    </table></div>
    ${list.length ? `<div class="table-foot"><span class="dim">${plural(list.length, "call")}${
      uploadId ? ` for upload #${uploadId}` : ""} · newest first</span></div>` : ""}
    </div>`;
}

function mount(el, store, ctx) {
  const input = content.querySelector("#logSearch");
  if (input) {
    input.value = filterText;
    input.oninput = () => { filterText = input.value.trim().toLowerCase(); applySearch(); };
    applySearch();
  }
  // Fetch on arrival (or when stale), and keep polling while a push runs.
  clearTimeout(refreshTimer);
  if (logs === null || Date.now() - fetchedAt > 3000) load(ctx);
  else if (anyRunning(store)) {
    refreshTimer = setTimeout(async () => {
      if (!location.hash.startsWith("#/logs")) return;
      try { store.data.uploads = await api.listUploads(); } catch (err) { /* next time */ }
      load(ctx);
    }, 3000);
  }
}

export default {
  id: "logs",
  icon: "≡",
  group: "Workspace",
  roles: ["admin", "analyst"],
  label: () => "Logs",
  crumb: (store) => (Number(store.route.param) ? ["Logs", `Upload #${store.route.param}`] : ["Logs"]),
  render,
  mount,
  actions: {
    setMethod(el, store, ctx) { method = el.dataset.method; ctx.rerender(); },
    toggleErrors(el, store, ctx) { errorsOnly = !errorsOnly; ctx.rerender(); },
    openUpload(el, store, ctx) { openUploadDialog(store, ctx, Number(el.dataset.id)); },
  },
};
