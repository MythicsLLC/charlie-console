// "Create DAT file": pick the validated components of one business
// object and bundle them into a single <BO>.dat — the same shape a real
// Oracle HDL business-object file has — then download it or queue it for the
// Upload to Cloud page. Opened from the Create DAT file card on a business
// object's screen, in both themes.

import { esc, plural } from "../util.js";
import { hdlFor, boKey, queueBo, buildBoDat, downloadDat } from "../hdl.js";
import { topLevelOf, childrenOf } from "../hdlLibraryData.js";
import { openModal, updateModal, closeModal } from "../ui/modal.js";
import { toast } from "../ui/toast.js";
import { progress, factsFor } from "./journey/status.js";

/** The business object's components in tree order, each with its depth. */
function treeOrder(store, components) {
  const out = [];
  const walk = (c, depth) => {
    out.push({ component: c, depth });
    childrenOf(store, components, c).forEach((k) => walk(k, depth + 1));
  };
  topLevelOf(store, components).forEach((c) => walk(c, 0));
  return out;
}

export const bundleFileName = (bo) => `${bo.replace(/\s+/g, "_")}.dat`;

/** Download the business object's validated components as one file — the
 *  same file the dialog makes with its default selection. */
export function downloadValidatedBundle(store, module, bo) {
  const workspace = store.activeWorkspace();
  const components = treeOrder(store, workspace.structure[module][bo])
    .map((r) => r.component).filter((c) => hdlFor(c).validated);
  if (!components.length) {
    toast(`None of ${bo}'s components has passed Validate yet.`);
    return;
  }
  const fileName = bundleFileName(bo);
  downloadDat(fileName, buildBoDat(store, components, workspace));
  toast(`Downloaded ${fileName} with ${plural(components.length, "component")}`, "success");
}

export function openBoBundleModal(store, ctx, module, bo) {
  const workspace = store.activeWorkspace();
  const components = workspace.structure[module][bo];
  const rows = treeOrder(store, components);
  const validated = rows.filter((r) => hdlFor(r.component).validated).map((r) => r.component);
  // Everything validated starts ticked; the dialog only ever offers those.
  const picked = new Set(validated);
  let preview = false;
  const fileName = bundleFileName(bo);

  const chosen = () => rows.map((r) => r.component).filter((c) => picked.has(c));

  const rowHtml = ({ component, depth }) => {
    const ok = hdlFor(component).validated;
    const { done, total } = progress(factsFor(store, workspace, module, bo, component));
    return `<label class="bundle-row${ok ? "" : " is-disabled"}" style="--depth:${depth}">
      <input type="checkbox" class="checkbox" data-act="pick" data-component="${esc(component)}"
        ${picked.has(component) ? "checked" : ""}${ok ? "" : " disabled"}>
      <span class="bundle-name">${esc(component)}</span>
      ${ok
        ? `<span class="pill success"><span class="pill-dot"></span>Validated</span>`
        : `<span class="bundle-why">Not validated · ${done} of ${total} steps</span>`}
    </label>`;
  };

  openModal({
    title: `Create DAT file — ${bo}`,
    body: () => {
      const list = chosen();
      const all = validated.length && list.length === validated.length;
      const some = list.length && !all;
      const text = list.length ? buildBoDat(store, list, workspace) : "";
      return `
        <div class="bundle-intro">
          <p class="pick-intro">Pick the validated components of <b>${esc(bo)}</b> to bundle into one file.</p>
          <button class="btn btn-sm" data-act="download"${list.length ? "" : " disabled"}>Download HDL file</button>
        </div>
        ${validated.length ? "" : `<div class="jr-blocked" style="margin-bottom:14px;">
          <b>Nothing to bundle yet.</b> None of ${esc(bo)}'s components has passed Validate.
          Validate at least one, then come back here.</div>`}
        <div class="bundle-list">
          <label class="bundle-head">
            <input type="checkbox" class="checkbox" data-act="pickAll" aria-label="Select every validated component"
              ${all ? "checked" : ""}${some ? " data-indeterminate" : ""}${validated.length ? "" : " disabled"}>
            <span>${validated.length} of ${plural(rows.length, "component")} validated</span>
            <span class="bundle-count">${list.length} selected</span>
          </label>
          ${rows.map(rowHtml).join("")}
        </div>
        <div class="bundle-file${list.length ? "" : " is-empty"}">
          <span class="bundle-file-icon" aria-hidden="true">▤</span>
          <div class="bundle-file-text">
            <span class="mono">${esc(fileName)}</span>
            <span class="dim">${list.length
              ? `${plural(list.length, "component")} · ${plural(text.split("\n").filter(Boolean).length, "line")}`
              : "Select at least one component"}</span>
          </div>
          <button class="btn btn-sm" data-act="togglePreview"${list.length ? "" : " disabled"}>${
            preview ? "Hide preview" : "Preview"}</button>
        </div>
        ${preview && list.length ? `<div class="code-block bundle-preview">${esc(text)}</div>` : ""}`;
    },
    foot: () => {
      const none = !chosen().length;
      // Download on its own at the left; Cancel and the main action at the right.
      return `<button class="btn foot-left" data-act="download"${none ? " disabled" : ""}>Download HDL file</button>
        <button class="btn" data-modal-close>Cancel</button>
        <button class="btn btn-primary" data-act="queue"${none ? " disabled" : ""}>Generate HDL</button>`;
    },
    actions: {
      pick(el) {
        if (el.checked) picked.add(el.dataset.component);
        else picked.delete(el.dataset.component);
        updateModal();
      },
      pickAll(el) {
        picked.clear();
        if (el.checked) validated.forEach((c) => picked.add(c));
        updateModal();
      },
      togglePreview() {
        preview = !preview;
        updateModal();
      },
      download() {
        downloadDat(fileName, buildBoDat(store, chosen(), workspace));
        toast(`Downloaded ${fileName}`, "success");
      },
      queue() {
        const list = chosen();
        const job = queueBo(boKey(workspace.id, module, bo), bo, Date.now(), list);
        closeModal();
        ctx.rerender();
        toast(`Generated ${job.name}.dat with ${plural(list.length, "component")} — push it from Push to cloud.`, "success");
      },
    },
  });
}
