// Changing a workspace's HDL structure after it exists: add modules, business
// objects or components, take individual components across from another
// workspace, or drop what is no longer needed.
//
// Copying only ever adds. Components this workspace already carries are left
// out of the copy list entirely, so nothing here can overwrite what is already
// configured against them.

import { esc, countStructure, plural } from "../util.js";
import { api } from "../api.js";
import { openModal, updateModal, closeModal } from "../ui/modal.js";
import * as picker from "../ui/structurePicker.js";
import { toast } from "../ui/toast.js";

export function openStructureEditor(store, ctx, workspace) {
  if (!store.isAdmin) {
    ctx.toast("Only administrators can change a workspace's structure");
    return;
  }

  const library = store.data.catalogLibrary;
  const original = picker.componentsOf(workspace.structure);
  // Edited in a copy: nothing changes on screen until it is saved.
  const draft = { structure: picker.clone(workspace.structure), copyFrom: null };

  const others = store.workspaces.filter((w) => w.id !== workspace.id);

  /** Components being added, and ones being removed that carry rules. */
  function delta() {
    const now = picker.componentsOf(draft.structure);
    const added = now.filter((c) => !original.includes(c));
    const removed = original.filter((c) => !now.includes(c));
    const losing = removed.map((component) => ({
      component,
      rules: store.appliedRules(workspace.id, component).length,
    }));
    return { added, removed, losing: losing.filter((x) => x.rules > 0) };
  }

  /** Components another workspace has that this one does not.
   *
   *  Measured against the workspace as saved, not the draft, so ticking a row
   *  does not make it vanish from the list underneath your cursor.
   */
  function copyCandidates() {
    const source = store.workspace(draft.copyFrom);
    if (!source) return { source: null, rows: [], skipped: 0 };
    const entries = picker.entriesOf(source.structure);
    const rows = entries.filter((e) => !original.includes(e.component));
    return { source, rows, skipped: entries.length - rows.length };
  }

  function copyPanel() {
    const { source, rows, skipped } = copyCandidates();
    const chosen = picker.componentsOf(draft.structure);

    return `<div class="assist" style="margin-bottom:14px;">
      <div class="form-field full">
        <label for="st_copy">Take components from another workspace</label>
        <select id="st_copy" data-act="copyFrom">
          <option value="">Choose a workspace…</option>
          ${others.map((w) => `<option value="${w.id}"${w.id === draft.copyFrom ? " selected" : ""}>${esc(w.name)}</option>`).join("")}
        </select>
      </div>
      ${!source ? `<span class="field-hint">Only components this workspace does not already carry are offered —
        copying adds, it never replaces.</span>` : ""}
      ${source && !rows.length ? `<div class="field-hint" style="margin-top:10px;">
        ${esc(source.name)} has nothing ${esc(workspace.name)} does not already carry.</div>` : ""}
      ${rows.length ? `<div class="copy-list">
        ${rows.map((e) => `<label class="copy-row">
          <input type="checkbox" class="checkbox" data-act="toggleCopy"
            data-module="${esc(e.module)}" data-bo="${esc(e.bo)}" data-component="${esc(e.component)}"
            ${chosen.includes(e.component) ? "checked" : ""}>
          <span class="copy-name">${esc(e.component)}</span>
          <span class="copy-path">${esc(e.module)} › ${esc(e.bo)}</span>
        </label>`).join("")}
      </div>` : ""}
      ${skipped ? `<div class="field-hint" style="margin-top:8px;">
        ${plural(skipped, "component")} left out — already here.</div>` : ""}
    </div>`;
  }

  function body() {
    const { added, removed, losing } = delta();
    const counts = countStructure(draft.structure);

    return `
      <p class="pick-intro">
        What <b>${esc(workspace.name)}</b> carries. Tick to add, untick to remove.
        <b>${plural(counts.components, "component")} selected.</b>
      </p>

      ${others.length ? copyPanel() : ""}

      ${added.length ? `<div class="verdict ok"><b>Adding ${plural(added.length, "component")}</b>
        ${added.map(esc).join(", ")}</div>` : ""}

      ${losing.length ? `<div class="verdict warn"><b>Removing these detaches rules</b>
        <ul>${losing.map((x) => `<li>${esc(x.component)} — ${plural(x.rules, "rule")}</li>`).join("")}</ul></div>`
        : removed.length ? `<div class="verdict warn"><b>Removing ${plural(removed.length, "component")}</b>
            ${removed.map(esc).join(", ")}</div>` : ""}

      <div style="margin-top:14px;">${picker.render(library, draft.structure, added)}</div>`;
  }

  function foot() {
    const empty = !countStructure(draft.structure).components;
    return `<button class="btn" data-modal-close>Cancel</button>
            <button class="btn btn-primary" data-act="save"${empty ? " disabled" : ""}>Save structure</button>`;
  }

  openModal({
    title: `${workspace.name} — structure`,
    body,
    foot,
    actions: {
      toggleModule: (el) => { picker.toggleModule(library, draft.structure, el.dataset.module); updateModal(); },
      toggleBo: (el) => { picker.toggleBo(library, draft.structure, el.dataset.module, el.dataset.bo); updateModal(); },
      toggleComponent: (el) => {
        picker.toggleComponent(library, draft.structure, el.dataset.module, el.dataset.bo, el.dataset.component);
        updateModal();
      },
      copyFrom: (el) => {
        draft.copyFrom = el.value ? Number(el.value) : null;
        updateModal();
      },
      toggleCopy: (el) => {
        const { module, bo, component } = el.dataset;
        picker.toggleComponent(library, draft.structure, module, bo, component);
        updateModal();
      },
      save: async () => {
        try {
          const updated = await api.updateWorkspace(workspace.id, { structure: draft.structure });
          closeModal();
          await ctx.reload();
          toast(updated.dropped
            ? `Structure saved — ${plural(updated.dropped, "rule")} detached`
            : "Structure saved");
        } catch (err) { ctx.toastError(err); }
      },
    },
  });
}
