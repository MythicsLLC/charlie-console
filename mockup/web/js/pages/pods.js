// A pod is one customer environment: the tenant, the HCM instance it runs on,
// the endpoint, and the service account used to load into it — one record.

import { splitView, detailHead, facts, pick, chosen, dkPick } from "../views/dark/split.js";
import { esc, relTime, value, plural, pickFile } from "../util.js";
import { api } from "../api.js";
import { statePill } from "../ui/chips.js";
import { openModal, closeModal, confirmModal, updateModal } from "../ui/modal.js";
import { toast } from "../ui/toast.js";
import { openMiscSetup } from "../ui/miscSetup.js";
import { summarize } from "../miscSetupData.js";
import { allReports, categoryOf, categoryLabel } from "../reportLibraryData.js";

const ENVIRONMENTS = ["Production", "UAT", "Development", "Test"];

function podForm(pod) {
  const editing = !!pod;
  return `<div class="form-grid">
    <div class="form-field"><label for="pod_name">Pod code</label>
      <input id="pod_name" value="${esc(pod ? pod.name : "")}" placeholder="ACME-UAT"></div>
    <div class="form-field"><label for="pod_env">Environment</label>
      <select id="pod_env">${ENVIRONMENTS.map((e) =>
        `<option${(pod ? pod.env : "UAT") === e ? " selected" : ""}>${e}</option>`).join("")}</select></div>
    <div class="form-field full"><label for="pod_customer">Customer</label>
      <input id="pod_customer" value="${esc(pod ? pod.customer : "")}" placeholder="ACME Corporation"></div>
    <div class="form-field full"><label for="pod_url">HCM endpoint</label>
      <input id="pod_url" value="${esc(pod ? pod.url : "")}" placeholder="https://acme-uat.fa.oraclecloud.com"></div>
    <div class="form-field full"><label for="pod_user">Service account</label>
      <input id="pod_user" value="${esc(pod ? pod.oracleUser : "")}" placeholder="SVC_HDL_UAT"></div>
    <div class="form-field full"><label for="pod_pass">Password</label>
      <input id="pod_pass" type="password"
        placeholder="${editing && pod.secret_set ? "leave blank to keep the stored password" : "required to connect"}">
      <span class="field-hint">Only the account name is stored; the password is discarded server-side.</span></div>
  </div>`;
}

const fields = () => ({
  name: value("pod_name"),
  customer: value("pod_customer"),
  env: value("pod_env"),
  url: value("pod_url"),
  oracleUser: value("pod_user"),
  password: value("pod_pass"),
});

// Each kind is loaded by running one of the Report Library's reports in the
// matching category on the pod, and is named after that category, so the
// library and this page call the same reference data the same thing.
const KINDS = {
  lookups: { label: categoryLabel("lookup"), category: "lookup" },
  mandatoryFields: { label: categoryLabel("mandatory"), category: "mandatory" },
};

// The report last used for each kind, so the next load offers it first.
const lastReport = {};

const reportsFor = (store, kind) => allReports(store).filter((r) => categoryOf(r) === KINDS[kind].category);
const asksAtRunTime = (report) => report.params.filter((p) => p.required && p.source === "prompt");

/** Last used, else the first that needs nothing typed at run time, else the first. */
function defaultReport(store, kind) {
  const list = reportsFor(store, kind);
  return list.find((r) => r.id === lastReport[kind])
    || list.find((r) => !asksAtRunTime(r).length)
    || list[0] || null;
}

// Anything without an `items` list is data from before lookups and
// mandatory fields loaded separately; treat it as not loaded.
const refOf = (pod, kind) => {
  const ref = pod.reference && pod.reference[kind];
  return ref && Array.isArray(ref.items) ? ref : null;
};

const podsFor = (store) =>
  store.isAdmin ? store.pods : store.pods.filter((p) => store.session.loadPods.includes(p.id));

// A tile that finished loading a moment ago gets a brief outline, so the
// change is visible after the list re-renders.
const isFresh = (ref) => Date.now() - Date.parse(ref.loaded_at) < 6000;

// Lookups and mandatory fields load independently, so each has its own tile.
function refTile(pod, kind) {
  const { label } = KINDS[kind];
  const ref = refOf(pod, kind);
  const names = ref ? ref.items.map((item) => item.name) : [];
  const off = pod.oracleUser ? "" : " disabled";
  return `<div class="ref-tile${ref ? " is-loaded" : ""}${ref && isFresh(ref) ? " is-fresh" : ""}">
    <div class="ref-head">
      <span class="ref-label">${label}</span>
      ${ref ? `<span class="ref-count">${ref.items.length}</span>` : ""}
    </div>
    ${ref
      ? `<div class="ref-names">${names.slice(0, 3).map((n) => `<code>${esc(n)}</code>`).join("")}${
          names.length > 3 ? `<span class="ref-more">+${names.length - 3} more</span>` : ""}</div>
         <div class="ref-meta">Loaded ${esc(relTime(ref.loaded_at))} by ${esc(ref.loaded_by)}${
           ref.report ? ` · via <span class="ref-report">${esc(ref.report)}</span>` : ""}</div>`
      : `<div class="ref-meta">${pod.oracleUser ? `Not loaded yet` : `Needs a service account`}</div>`}
    <button class="btn btn-sm${ref ? "" : " btn-primary"}" data-act="loadRef" data-kind="${kind}" data-id="${pod.id}"${off}>${
      ref ? "Reload" : "Load"} ${label}</button>
  </div>`;
}

// Pod-specific setup (action codes and status mapping). Administrators only.
function miscTile(pod) {
  const saved = pod.miscSetup;
  return `<div class="ref-tile${saved ? " is-loaded" : ""}">
    <div class="ref-head"><span class="ref-label">Miscellaneous setup</span></div>
    ${saved
      ? `<div class="ref-meta ref-summary">${esc(summarize(saved))}</div>
         <div class="ref-meta">Saved ${esc(relTime(saved.updated_at))} by ${esc(saved.updated_by)}</div>`
      : `<div class="ref-meta">Action codes and status mapping are not set up yet</div>`}
    <button class="btn btn-sm${saved ? "" : " btn-primary"}" data-act="openMisc" data-id="${pod.id}">${
      saved ? "Edit setup" : "Miscellaneous setup"}</button>
  </div>`;
}

function formatSize(bytes) {
  if (bytes == null) return "";
  if (bytes < 1024) return ` · ${bytes} B`;
  if (bytes < 1024 * 1024) return ` · ${(bytes / 1024).toFixed(1)} KB`;
  return ` · ${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// The mapping file a pod loads transformations from. Uploaded by hand —
// nothing here reads its contents, only its name, so any file type is fine.
function transformationTile(pod) {
  const file = pod.transformationFile;
  return `<div class="ref-tile${file ? " is-loaded" : ""}">
    <div class="ref-head"><span class="ref-label">Transformation file</span></div>
    ${file
      ? `<div class="ref-meta ref-summary mono">${esc(file.name)}${formatSize(file.size)}</div>
         <div class="ref-meta">Uploaded ${esc(relTime(file.uploaded_at))} by ${esc(file.uploaded_by)}</div>`
      : `<div class="ref-meta">No transformation file uploaded yet</div>`}
    <button class="btn btn-sm${file ? "" : " btn-primary"}" data-act="openTransformUpload" data-id="${pod.id}">${
      file ? "Replace file" : "Upload transformation file"}</button>
  </div>`;
}

function openTransformationUpload(store, ctx, pod) {
  let chosen = null; // { name, size } — nothing here reads the file's contents

  openModal({
    title: `Upload transformation file — ${pod.name}`,
    body: () => `
      <p class="pick-intro">Upload the file ${esc(pod.name)} uses to transform data while loading.</p>
      <div class="excel-strip">
        <span class="excel-icon">🔀</span>
        <div><b>Transformation file</b><div class="dim">
          ${chosen
            ? `<span class="mono">${esc(chosen.name)}</span>${formatSize(chosen.size)}`
            : pod.transformationFile
              ? `<span class="mono">${esc(pod.transformationFile.name)}</span> (current)`
              : "No file selected"}
        </div></div>
        <button class="btn btn-sm" style="margin-left:auto;" data-act="choose">Choose file</button>
      </div>
      ${pod.transformationFile && !chosen
        ? `<p class="field-hint" style="margin-top:10px;">Uploaded ${esc(relTime(pod.transformationFile.uploaded_at))}
             by ${esc(pod.transformationFile.uploaded_by)}. Choosing a new file replaces it.</p>`
        : ""}`,
    foot: () => `
      ${pod.transformationFile ? `<button class="btn btn-danger" style="margin-right:auto;" data-act="remove">Remove file</button>` : ""}
      <button class="btn" data-modal-close>Cancel</button>
      <button class="btn btn-primary"${chosen ? "" : " disabled"} data-act="upload">Upload</button>`,
    actions: {
      choose: () => pickFile(".csv,.xlsx,.xls,.json,.xml,.txt", (file) => {
        chosen = { name: file.name, size: file.size };
        updateModal();
      }),
      upload: async () => {
        if (!chosen) return;
        try {
          await api.saveTransformationFile(pod.id, chosen);
          closeModal();
          await ctx.reload();
          toast(`Uploaded ${chosen.name} for ${pod.name}`, "success");
        } catch (err) { ctx.toastError(err); }
      },
      remove: async () => {
        try {
          await api.removeTransformationFile(pod.id);
          closeModal();
          await ctx.reload();
          toast(`Removed the transformation file for ${pod.name}`);
        } catch (err) { ctx.toastError(err); }
      },
    },
  });
}

// Load lookups or mandatory fields by running a Report Library report on
// the pod. The run is logged against the report too, so the Report Library's
// history shows every load it served.
function openLoadReference(store, ctx, pod, kind) {
  const { label } = KINDS[kind];
  const list = reportsFor(store, kind);
  let picked = defaultReport(store, kind);
  let busy = false;

  const option = (report) => {
    const asks = asksAtRunTime(report);
    const run = report.runs[0];
    return `<label class="load-opt${picked && picked.id === report.id ? " is-picked" : ""}">
      <input type="radio" name="loadReport" data-act="pick" data-id="${report.id}"${picked && picked.id === report.id ? " checked" : ""}>
      <span class="load-opt-text">
        <b>${esc(report.name)}</b>
        <span class="mono">${esc(report.path)}</span>
        <span class="dim">${report.description ? `${esc(report.description)} ` : ""}${
          asks.length ? `Asks for ${asks.map((p) => esc(p.label || p.name)).join(", ")} at run time; left blank here so every value loads.` : ""}</span>
      </span>
      <span class="load-opt-meta">${run ? `${esc(run.status)} · ${esc(relTime(run.at))}` : "Never run"}</span>
    </label>`;
  };

  openModal({
    title: `Load ${label} — ${pod.name}`,
    body: () => list.length
      ? `<p class="pick-intro">Pick a report to run on <b>${esc(pod.name)}</b>. Its results replace this pod's ${label}.</p>
         <div class="load-list">${list.map(option).join("")}</div>`
      : `<div class="jr-blocked"><b>No ${label} reports yet.</b> Add one to the Report Library
           under <i>${label}</i>, then load from here.</div>
         ${store.isAdmin ? `<p style="margin-top:14px;"><a class="btn btn-sm" href="#/reportLibrary" data-modal-close>Open Report Library</a></p>` : ""}`,
    foot: () => `<button class="btn" data-modal-close>Cancel</button>
      <button class="btn btn-primary" data-act="run"${picked && !busy ? "" : " disabled"}>${
        busy ? "Loading…" : picked ? `Run ${esc(picked.name)}` : `Load ${label.toLowerCase()}`}</button>`,
    actions: {
      pick(el) {
        picked = list.find((r) => r.id === Number(el.dataset.id)) || picked;
        updateModal();
      },
      async run() {
        if (!picked || busy) return;
        busy = true;
        updateModal();
        const report = picked;
        try {
          const result = await api.loadReference(pod.id, kind, report.name);
          lastReport[kind] = report.id;
          report.runs.unshift({ at: new Date().toISOString(), status: "Succeeded", rows: result.count ?? 0,
            by: store.session.username, values: {}, pod: pod.name, message: "" });
          closeModal();
          await ctx.reload();
          toast(result.message, "success");
        } catch (err) {
          report.runs.unshift({ at: new Date().toISOString(), status: "Failed", rows: 0,
            by: store.session.username, values: {}, pod: pod.name, message: err.message || String(err) });
          busy = false;
          updateModal();
          ctx.toastError(err);
        }
      },
    },
  });
}

function podCard(pod, store) {
  const admin = store.isAdmin;
  const workspaces = store.workspaces.filter((w) => w.podId === pod.id).length;
  return `<article class="pod-card">
    <header class="pod-head">
      <div class="pod-id">
        <h2 class="pod-name">${esc(pod.name)}</h2>
        <span class="badge">${esc(pod.env)}</span>
        <span class="dim">${esc(pod.customer)}</span>
      </div>
      ${admin ? `<div class="pod-tools">
        ${statePill(pod.status)}
        <button class="btn btn-sm" data-act="test" data-id="${pod.id}">Test</button>
        <button class="btn btn-sm" data-act="edit" data-id="${pod.id}">Edit</button>
        <button class="btn btn-sm btn-danger" data-act="remove" data-id="${pod.id}">Delete</button>
      </div>` : ""}
    </header>
    ${admin ? `<div class="pod-meta">
      <span class="mono">${esc(pod.url)}</span>
      ${pod.oracleUser ? `<span>${esc(pod.oracleUser)}${pod.secret_set ? "" : " (no password)"}</span>` : ""}
      <span>${plural(workspaces, "workspace")}</span>
      <span>${pod.checked_at ? `Checked ${esc(relTime(pod.checked_at))}` : "Never tested"}</span>
    </div>` : ""}
    ${pod.oracleUser ? "" : `<div class="pod-note">${admin
      ? "No service account yet. Add one with Edit before anything can load from this pod."
      : "This pod isn't ready to load from yet. An administrator needs to add a service account."}</div>`}
    <div class="ref-grid">${refTile(pod, "lookups")}${refTile(pod, "mandatoryFields")}${
      admin ? miscTile(pod) + transformationTile(pod) : ""}</div>
  </article>`;
}

// ------------------------------------------------------ dark: list + detail
function renderDark(store) {
  const pods = podsFor(store);
  const pod = pick(pods, chosen("pods"));
  const items = pods.map((p) => ({
    act: "dkPick", data: { page: "pods", id: p.id }, active: pod && p.id === pod.id,
    dot: p.reachable ? "ok" : p.oracleUser ? "warn" : "bad",
    title: esc(p.name), sub: `${esc(p.customer)} · ${esc(p.env)}`,
  }));
  return splitView({
    title: "Pods",
    intro: store.isAdmin ? "One per customer environment." : "Load lookups and mandatory fields for your pods.",
    tools: store.isAdmin ? `<button class="btn btn-sm btn-primary" data-act="add">Add</button>` : "",
    groups: [{ items }],
    empty: store.isAdmin ? "No pods yet. Add one to start loading lookups." : "No pods are assigned to you yet.",
    detail: pod ? `<div class="dk-pod">${podCard(pod, store)}</div>` : `<div class="dk-empty">Pick a pod.</div>`,
  });
}

export default {
  id: "pods",
  icon: "◫",
  group: "Administration",
  roles: ["admin", "analyst"],
  label: () => "Pods",
  crumb: () => ["Pods"],
  renderDark,

  render(store) {
    const pods = podsFor(store);
    const admin = store.isAdmin;
    return `
      <div class="page-header">
        <div><h1>Pods</h1>
          <p>${admin
            ? "Customer environments, and the reference data pulled from each."
            : "Load lookups and mandatory fields for your pods."}</p></div>
        ${admin ? `<div class="page-actions"><button class="btn btn-primary" data-act="add">+ Add pod</button></div>` : ""}
      </div>
      ${pods.length
        ? `<div class="pod-list">${pods.map((pod) => podCard(pod, store)).join("")}</div>`
        : `<div class="empty-note">${admin
            ? "No pods yet. Add one to start loading lookups and mandatory fields."
            : "No pods are assigned to you yet. Ask an administrator to give you access to a pod."}</div>`}`;
  },

  actions: {
    dkPick,
    openMisc: (el, store, ctx) => openMiscSetup(store, ctx, Number(el.dataset.id)),
    openTransformUpload: (el, store, ctx) => openTransformationUpload(store, ctx, store.pod(Number(el.dataset.id))),

    loadRef(el, store, ctx) {
      openLoadReference(store, ctx, store.pod(Number(el.dataset.id)), el.dataset.kind);
    },

    add(el, store, ctx) {
      openModal({
        title: "Add pod",
        body: () => podForm(null),
        foot: () => `<button class="btn" data-modal-close>Cancel</button>
                     <button class="btn btn-primary" data-act="save">Add pod</button>`,
        actions: {
          save: async () => {
            try {
              await api.createPod(fields());
              closeModal();
              await ctx.reload();
              toast("Pod added");
            } catch (err) { ctx.toastError(err); }
          },
        },
      });
    },

    edit(el, store, ctx) {
      const pod = store.pod(Number(el.dataset.id));
      openModal({
        title: `Edit ${pod.name}`,
        body: () => podForm(pod),
        foot: () => `<button class="btn" data-modal-close>Cancel</button>
                     <button class="btn btn-primary" data-act="save">Save</button>`,
        actions: {
          save: async () => {
            try {
              await api.updatePod(pod.id, fields());
              closeModal();
              await ctx.reload();
              toast("Pod updated");
            } catch (err) { ctx.toastError(err); }
          },
        },
      });
    },

    async test(el, store, ctx) {
      el.disabled = true;
      try {
        const result = await api.testPod(Number(el.dataset.id));
        await ctx.reload();
        toast(result.message, result.pod.status === "Connected" ? undefined : "error");
      } catch (err) {
        ctx.toastError(err);
      } finally {
        el.disabled = false;
      }
    },

    remove(el, store, ctx) {
      const pod = store.pod(Number(el.dataset.id));
      confirmModal({
        title: "Delete pod",
        message: `Delete <b>${esc(pod.name)}</b>? Pods carrying workspaces cannot be removed.`,
        confirmLabel: "Delete pod",
        danger: true,
        onConfirm: async () => {
          try {
            await api.deletePod(pod.id);
            await ctx.reload();
            toast("Pod deleted");
          } catch (err) { ctx.toastError(err); }
        },
      });
    },
  },
};
