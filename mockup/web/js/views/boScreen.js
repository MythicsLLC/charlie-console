// The business-object screen. Clicking a business object in the HDL
// structure opens this in place of a component's steps: what the business
// object holds, and everything you can do with it as a whole — upload its
// Excel workbook, bundle validated components for the cloud, and manage its
// cloud queue — laid out as cards. Both themes render the same markup
// (the light detail pane and the dark workbench stage); the actions live in
// workspaceDetail.js.

import { esc, plural, relTime } from "../util.js";
import { hdlFor, boKey, isDatReady, queueJobs, boQueuedAt } from "../hdl.js";
import { topLevelOf, childrenOf, catalogFlag } from "../hdlLibraryData.js";
import { progress, factsFor } from "./journey/status.js";
import { bundleFileName } from "./bundle.js";
import { statePill } from "../ui/chips.js";
import { resultLine } from "./pushStatus.js";

// Whether the main area shows a business object (true) or a component.
let boView = false;
export const isBoView = () => boView;
export function setBoView(on) {
  boView = !!on;
}

function treeOrder(store, components) {
  const out = [];
  const walk = (c, depth) => {
    out.push({ component: c, depth });
    childrenOf(store, components, c).forEach((k) => walk(k, depth + 1));
  };
  topLevelOf(store, components).forEach((c) => walk(c, 0));
  return out;
}

function card({ icon, tone = "", title, body, status, actions, featured = false, corner = "" }) {
  return `<article class="bo-card${featured ? " is-featured" : ""}">
    <div class="bo-card-top">
      <div class="bo-card-icon ${tone}" aria-hidden="true">${icon}</div>
      ${corner}
    </div>
    <h3 class="bo-card-title">${title}</h3>
    <p class="bo-card-body">${body}</p>
    <div class="bo-card-status">${status}</div>
    <div class="bo-card-actions">${actions}</div>
  </article>`;
}

export function renderBoScreen(store, workspace) {
  const { module, bo } = store.sel;
  const components = workspace.structure[module][bo];
  const rows = treeOrder(store, components);
  const key = boKey(workspace.id, module, bo);
  const jobs = queueJobs().filter((job) => job.key === key);
  const latest = boQueuedAt(key);
  const ready = components.filter(isDatReady).length;
  const validated = components.filter((c) => hdlFor(c).validated).length;
  const mandatory = components.filter((c) => catalogFlag(store.data.catalogStatus, "mandatory", module, bo, c));
  const mandatoryDone = mandatory.filter((c) => hdlFor(c).validated).length;
  const file = bundleFileName(bo);
  const pod = store.podOf(workspace);
  const pushes = (store.data.uploads || []).filter((u) => u.workspaceId === workspace.id && u.bo === bo);
  const lastPush = pushes[0] || null;
  // The Customer Data workbook: one per business object, one sheet per component.
  const withWorkbook = components.filter((c) => hdlFor(c).sourceFile);
  const workbook = withWorkbook.length ? hdlFor(withWorkbook[0]).sourceFile : null;
  const data = `data-module="${esc(module)}" data-bo="${esc(bo)}"`;

  const cards = [
    card({
      icon: "▦", tone: "is-green",
      title: "Upload Customer Data",
      body: `One workbook for all of ${esc(bo)}, with a sheet per component.`,
      status: workbook
        ? `<span class="pill success"><span class="pill-dot"></span>Uploaded</span>
           <span class="mono">${esc(workbook)}</span> · ${withWorkbook.length} of ${plural(components.length, "sheet")}`
        : `<span class="pill">No workbook yet</span>`,
      actions: `<button class="btn" data-act="uploadBo" ${data}>${workbook ? "Upload again" : "Upload Excel…"}</button>`,
    }),
    card({
      icon: "⇪", tone: "is-accent", featured: true,
      corner: `<button class="btn btn-sm" data-act="boDownloadHdl" ${data}${validated ? "" : " disabled"}
        title="${validated ? `Download ${esc(file)} with every validated component` : "Validate a component first"}">Download HDL file</button>`,
      title: "Create DAT file",
      body: `Bundle validated components into one <span class="mono">${esc(file)}</span>.`,
      status: `<span class="bo-meter"><i style="width:${components.length ? Math.round((validated / components.length) * 100) : 0}%"></i></span>
        ${validated} of ${plural(components.length, "component")} validated`,
      actions: `<button class="btn btn-primary" data-act="bundleBo" ${data}>Generate HDL</button>`,
    }),
    card({
      icon: "☁", tone: jobs.length || (lastPush && lastPush.status === "In progress") ? "is-accent" : "",
      title: "Push to cloud",
      body: jobs.length
        ? `${plural(jobs.length, "DAT file")} ready to push to ${esc(pod ? pod.name : "the pod")}.`
        : lastPush
          ? `Last pushed by ${esc(lastPush.startedBy)} ${esc(relTime(lastPush.startedAt))}: ${esc(resultLine(lastPush))}.`
          : `Nothing pushed yet. Create a DAT file first.`,
      status: lastPush
        ? `${statePill(lastPush.status)} <span class="mono">${esc(lastPush.fileName)}</span>`
        : jobs.length
          ? `<span class="pill accent"><span class="pill-dot"></span>Ready to push</span> Latest ${esc(relTime(new Date(latest).toISOString()))}`
          : `<span class="pill">Not pushed</span>`,
      actions: `<button class="btn${jobs.length ? " btn-primary" : ""}" data-act="openPush" ${data}>Load to Cloud</button>`,
    }),
  ].join("");

  const list = rows.map(({ component, depth }) => {
    const { done, total } = progress(factsFor(store, workspace, module, bo, component));
    const isMandatory = catalogFlag(store.data.catalogStatus, "mandatory", module, bo, component);
    const ok = hdlFor(component).validated;
    return `<button class="bo-comp" style="--depth:${depth}" data-act="pickComponent"
        data-module="${esc(module)}" data-bo="${esc(bo)}" data-component="${esc(component)}">
      <span class="bo-comp-name">${esc(component)}${isMandatory ? ` <span class="bo-req" title="Mandatory">*</span>` : ""}</span>
      <span class="bo-comp-progress"><span class="bo-meter"><i style="width:${Math.round((done / total) * 100)}%"></i></span>
        <span>${done} of ${total} steps</span></span>
      ${ok ? `<span class="pill success"><span class="pill-dot"></span>Validated</span>` : `<span class="pill">In progress</span>`}
      <span class="bo-comp-chev" aria-hidden="true">›</span>
    </button>`;
  }).join("");

  return `<div class="bo-screen">
    <header class="bo-hero">
      <div class="bo-hero-text">
        <div class="bo-kicker">${esc(module)} · Business object</div>
        <h1>${esc(bo)}</h1>
        <div class="bo-facts">
          <span><b>${components.length}</b> ${components.length === 1 ? "component" : "components"}</span>
          <span><b>${mandatoryDone}/${mandatory.length}</b> mandatory validated</span>
          <span><b>${ready}</b> ready for the cloud</span>
          ${jobs.length ? `<span class="bo-queued">☁ In the cloud queue</span>` : ""}
        </div>
      </div>
    </header>
    <section class="bo-cards" aria-label="${esc(bo)} actions">${cards}</section>
    <section class="bo-comps panel">
      <div class="panel-header"><div><h2>Components</h2><p>Open one to see its steps.</p></div></div>
      <div class="bo-comp-list">${list || `<div class="empty-note">No components in ${esc(bo)} yet.</div>`}</div>
    </section>
  </div>`;
}
