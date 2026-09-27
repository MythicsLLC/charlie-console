// Pushing a business object's .dat to its pod, and watching it land.
//
// The server runs the push (server/uploads.py): it builds the .dat, uploads
// it to UCM, submits the data set, then polls the instance until the import
// and load phases finish. The console polls the server (GET /api/uploads/{id})
// every two seconds while a push is running and shows its steps; every call
// made to the instance is on the Logs page (pages/logs.js).
//
// Two dialogs share the same status view:
//  - openPushDialog: from a business object's "Push to cloud" card — what's
//    waiting to push, pushing it, and its pushes so far;
//  - openUploadDialog: one upload, from the Audit page.

import { esc, plural, relTime } from "../util.js";
import { api } from "../api.js";
import { statePill } from "../ui/chips.js";
import { openModal, updateModal, isModalOpen } from "../ui/modal.js";
import { toast } from "../ui/toast.js";
import { hdlFor, boKey, queueBo, queueJobs, clearJobs } from "../hdl.js";
import { formatStamp } from "../queueView.js";

const POLL_MS = 2000;

const time = (iso) => (iso ? formatStamp(Date.parse(iso)).split(", ")[1] : "");
const running = (upload) => upload && upload.status === "In progress";

export function duration(seconds) {
  if (seconds == null) return "—";
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const m = Math.floor(seconds / 60);
  return `${m} min ${Math.round(seconds - m * 60)} s`;
}

/** "48 loaded · 3 in error", or why nothing loaded. */
export function resultLine(upload) {
  const c = upload.counts;
  if (upload.status === "Failed") return `Stopped at ${upload.phase}`;
  if (running(upload)) return `${upload.phase}…`;
  return `${c.loaded} loaded${c.errors ? ` · ${c.errors} in error` : ""}`;
}

const STEP_MARK = { done: "✓", failed: "✕", running: "", waiting: "", skipped: "–" };
const STEP_SIDE = { build: "Charlie", ucm: "Instance", submit: "Instance", import: "Instance", load: "Instance" };

function meter(label, value, total, tone) {
  const pct = total ? Math.round((value / total) * 100) : 0;
  return `<div class="push-meter">
    <div class="push-meter-top"><span>${label}</span><b>${value}<span> / ${total}</span></b></div>
    <div class="push-bar ${tone}"><i style="width:${pct}%"></i></div>
  </div>`;
}

/** One upload's status: summary, counts and steps. Its API calls live on the
 *  Logs page; `logLink: false` leaves out the way there (the push dialog). */
export function statusPanel(upload, { logLink = true } = {}) {
  const c = upload.counts;
  const live = running(upload);
  const steps = upload.steps.map((step) => `<li class="push-step is-${step.state}">
      <span class="push-step-mark" aria-hidden="true">${STEP_MARK[step.state]}</span>
      <div class="push-step-text">
        <div class="push-step-top"><b>${esc(step.label)}</b>
          <span class="push-side">${STEP_SIDE[step.key]}</span>
          <span class="push-step-time">${step.finishedAt ? time(step.finishedAt) : step.startedAt ? `since ${time(step.startedAt)}` : ""}</span></div>
        <div class="push-step-detail">${esc(step.detail)}</div>
      </div>
    </li>`).join("");
  return `<div class="push-panel">
    <div class="push-summary">
      <div class="push-summary-main">
        <div class="push-file"><span class="mono">${esc(upload.fileName)}</span> ${statePill(upload.status)}</div>
        <div class="push-where">${esc(upload.module)} › ${esc(upload.bo)} → <b>${esc(upload.podName)}</b> · pushed by ${esc(upload.startedBy)}
          ${esc(relTime(upload.startedAt))} · ${live ? `running ${duration(upload.durationSeconds)}` : `took ${duration(upload.durationSeconds)}`}</div>
      </div>
      <dl class="push-ids">
        <div><dt>Content ID</dt><dd class="mono">${esc(upload.contentId || "—")}</dd></div>
        <div><dt>Request ID</dt><dd class="mono">${esc(upload.requestId || "—")}</dd></div>
      </dl>
    </div>
    <div class="push-meters">
      ${meter("Imported", c.imported, c.records, "")}
      ${meter("Loaded", c.loaded, c.records, "is-ok")}
      ${meter("In error", c.errors, c.records, "is-bad")}
    </div>
    <section>
      <h4 class="push-h">What's happening ${live ? `<span class="push-live"><span class="push-dot"></span>Live</span>` : ""}</h4>
      <ol class="push-steps">${steps}</ol>
    </section>
    <div class="push-foot">
      <span class="push-note">Simulated instance — nothing is sent to a real pod in this mockup.</span>
      ${logLink ? `<a class="push-log-link" href="#/logs/${upload.id}" data-modal-close>View API log ›</a>` : ""}
    </div>
  </div>`;
}

/** Keep the audit summary in step with a fresh snapshot, so lists that
 *  show this upload (the dialog's history, the audit) never lag behind it. */
function syncSummary(store, upload) {
  const list = store.data.uploads || (store.data.uploads = []);
  const { calls, ...summary } = upload;
  const at = list.findIndex((u) => u.id === upload.id);
  if (at === -1) list.unshift(summary);
  else list[at] = summary;
}

/** Once an upload finishes: refresh everything, then repaint the dialog. */
const settle = (ctx) => async () => {
  await ctx.reload();
  if (isModalOpen()) updateModal();
};

/** Poll one upload while it runs; `onUpdate` gets each fresh snapshot. */
function poller(onUpdate, onFinish) {
  let timer = null;
  let stopped = false;
  const tick = async (id) => {
    try {
      const upload = await api.getUpload(id);
      if (stopped) return;
      onUpdate(upload);
      if (running(upload)) timer = setTimeout(() => tick(id), POLL_MS);
      else onFinish(upload);
    } catch (err) {
      if (!stopped) timer = setTimeout(() => tick(id), POLL_MS * 2);
    }
  };
  return {
    watch(id) { clearTimeout(timer); tick(id); },
    stop() { stopped = true; clearTimeout(timer); },
  };
}

/** One upload's live status, from the audit. */
export function openUploadDialog(store, ctx, uploadId) {
  let upload = null;
  const watch = poller((u) => { upload = u; syncSummary(store, u); updateModal(); }, settle(ctx));
  openModal({
    title: `Upload #${uploadId}`,
    size: "large",
    body: () => (upload ? statusPanel(upload) : `<div class="push-loading">Asking the server for the latest status…</div>`),
    foot: () => `<button class="btn btn-primary" data-modal-close>Close</button>`,
    onClose: () => watch.stop(),
  });
  watch.watch(uploadId);
}

/** A business object's push dialog: what's waiting, push it, watch it land. */
export function openPushDialog(store, ctx, workspaceId, module, bo) {
  const workspace = store.workspace(workspaceId) || store.activeWorkspace();
  const pod = store.podOf(workspace);
  const key = boKey(workspace.id, module, bo);
  const allComponents = workspace.structure[module][bo];
  const history = () => (store.data.uploads || []).filter((u) => u.workspaceId === workspace.id && u.bo === bo);
  let current = null; // full snapshot of the upload being shown
  let busy = false;

  const watch = poller((u) => { current = u; syncSummary(store, u); updateModal(); }, settle(ctx));

  const waiting = () => queueJobs().filter((job) => job.key === key);
  const validated = () => allComponents.filter((c) => hdlFor(c).validated);
  const uploading = () => !!(current && current.status === "In progress");

  // What "Start upload" would push, or why it can't.
  const startBlocker = () => {
    if (!pod) return "This workspace has no pod to push to";
    if (busy || uploading()) return "An upload is already running";
    if (!waiting().length && !validated().length) return `Validate a component of ${bo} first`;
    return "";
  };

  /** Push one DAT file (a queued job) to the pod and follow it live. */
  async function pushJob(job) {
    if (!job || busy) return;
    busy = true;
    updateModal();
    const components = job.components || allComponents;
    try {
      const upload = await api.createUpload({
        workspaceId: workspace.id, module, bo, name: job.name,
        fileName: `${job.name.replace(/\s+/g, "_")}.dat`, components,
        validated: components.filter((c) => hdlFor(c).validated),
      });
      clearJobs([job.id]);
      current = upload;
      syncSummary(store, upload);
      busy = false;
      updateModal();
      ctx.rerender();
      toast(`Pushing ${upload.fileName} to ${upload.podName}…`);
      watch.watch(upload.id);
    } catch (err) {
      busy = false;
      updateModal();
      ctx.toastError(err);
    }
  }

  const waitingHtml = () => {
    const jobs = waiting();
    if (!jobs.length) return "";
    return jobs.map((job) => {
      const comps = job.components || allComponents;
      return `<div class="push-ready">
        <span class="push-ready-icon" aria-hidden="true">▤</span>
        <div class="push-ready-text">
          <b class="mono">${esc(job.name.replace(/\s+/g, "_"))}.dat</b>
          <span>${plural(comps.length, "component")}: ${comps.map(esc).join(", ")} · created ${esc(relTime(new Date(job.queuedAt).toISOString()))}</span>
        </div>
        <button class="btn btn-sm" data-act="dropJob" data-id="${job.id}">Remove</button>
        <button class="btn btn-primary" data-act="push" data-id="${job.id}"${busy ? " disabled" : ""}${
          pod ? "" : " disabled"}>Push to ${esc(pod ? pod.name : "pod")}</button>
      </div>`;
    }).join("");
  };

  const historyHtml = () => {
    const rows = history();
    if (!rows.length) return "";
    return `<section class="push-history">
      <h4 class="push-h">Pushes of ${esc(bo)}</h4>
      <div class="push-history-list">${rows.map((u) => `<button class="push-history-row${current && current.id === u.id ? " is-active" : ""}"
          data-act="show" data-id="${u.id}">
        ${statePill(u.status)}
        <span class="mono">${esc(u.fileName)}</span>
        <span class="dim">#${u.id} · ${esc(u.startedBy)} · ${esc(relTime(u.startedAt))}</span>
        <span class="push-history-result">${esc(resultLine(u))}</span>
      </button>`).join("")}</div>
    </section>`;
  };

  openModal({
    title: `Push to cloud — ${bo}`,
    size: "large",
    body: () => `
      <p class="pick-intro">Push ${esc(bo)} to <b>${esc(pod ? pod.name : "the workspace's pod")}</b> and follow each step.</p>
      ${waiting().length ? `<section class="push-waiting">
        <h4 class="push-h">Ready to push</h4>
        ${waitingHtml()}
      </section>` : ""}
      ${current ? statusPanel(current, { logLink: false }) : ""}
      ${historyHtml()}`,
    foot: () => {
      const blocker = startBlocker();
      const next = waiting().slice(-1)[0];
      return `<a class="btn foot-left" href="#/cloudUpload" data-modal-close>Open Audit</a>
        <button class="btn" data-modal-close>Close</button>
        <button class="btn btn-primary" data-act="start"${blocker ? ` disabled title="${esc(blocker)}"` : ` title="${esc(next
          ? `Push ${next.name.replace(/\s+/g, "_")}.dat to ${pod.name}`
          : `Bundle ${bo}'s validated components and push them to ${pod.name}`)}"`}>${busy || uploading() ? "Uploading…" : "Start upload"}</button>`;
    },
    onClose: () => watch.stop(),
    actions: {
      push(el) {
        pushJob(waiting().find((j) => j.id === Number(el.dataset.id)));
      },
      // The footer's one-click upload: the newest waiting DAT file, or — when
      // none is waiting — a fresh one from the validated components.
      start() {
        if (startBlocker()) return;
        const job = waiting().slice(-1)[0] || queueBo(key, bo, Date.now(), validated());
        pushJob(job);
      },
      dropJob(el) {
        clearJobs([Number(el.dataset.id)]);
        updateModal();
        ctx.rerender();
      },
      show(el) {
        watch.watch(Number(el.dataset.id));
      },
    },
  });
  // Open on the latest push, live if it's still running.
  const latest = history()[0];
  if (latest) watch.watch(latest.id);
}
