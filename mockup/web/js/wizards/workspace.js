// Creating an HDL workspace. Administrators only - the server enforces it too.
//
// Step 2 is where the HDL catalog stopped being its own page: the admin picks
// entries out of the catalog library and those choices become the workspace's
// structure tree.

import { esc, value, countStructure, plural } from "../util.js";
import { api } from "../api.js";
import { userChip } from "../ui/chips.js";
import { openModal, updateModal, closeModal } from "../ui/modal.js";
import * as picker from "../ui/structurePicker.js";
import { toast } from "../ui/toast.js";

const STEPS = ["Details", "HDL structure", "Access", "Review"];

/** Pass `source` to clone it: same wizard, pre-filled, every step still editable. */
export function openWorkspaceWizard(store, ctx, source) {
  if (!store.isAdmin) {
    ctx.toast("Only administrators can create workspaces");
    return;
  }
  if (!store.pods.length) {
    ctx.toast("Add a pod first — a workspace has to run on one");
    return;
  }

  const library = store.data.catalogLibrary;
  const cloning = !!source;
  const draft = cloning
    ? {
        step: 1,
        name: `${source.name} (copy)`,
        podId: source.podId,
        // Deep-copied: editing the draft must not touch the workspace on screen.
        structure: picker.clone(source.structure),
        members: source.members.filter((m) => m !== store.session.username),
      }
    : {
        step: 1,
        name: "",
        podId: store.pods[0].id,
        structure: {},
        members: [],
      };

  /** Step 1 lives in real inputs, so capture it before any re-render. */
  function stash() {
    const name = document.getElementById("wsb_name");
    const pod = document.getElementById("wsb_pod");
    if (name) draft.name = name.value;
    if (pod) draft.podId = Number(pod.value);
  }

  function stepBar() {
    return `<div class="wizard-steps">${STEPS.map(
      (label, i) => `<div class="wizard-step${draft.step >= i + 1 ? " active" : ""}${draft.step > i + 1 ? " done" : ""}">
          <div class="bar"></div><span class="wizard-step-label">${label}</span>
        </div>`
    ).join("")}</div>`;
  }

  function detailsStep() {
    return `<div class="form-grid">
      <div class="form-field full">
        <label for="wsb_name">Workspace name</label>
        <input id="wsb_name" value="${esc(draft.name)}" placeholder="ACME UAT Migration">
      </div>
      <div class="form-field full">
        <label for="wsb_pod">Pod</label>
        <select id="wsb_pod">
          ${store.pods
            .map(
              (pod) =>
                `<option value="${pod.id}"${pod.id === draft.podId ? " selected" : ""}>${esc(pod.name)} — ${esc(pod.customer)} (${esc(pod.env)})</option>`
            )
            .join("")}
        </select>
        <span class="field-hint">A pod is the customer and its HCM instance together. The workspace inherits both.</span>
      </div>
    </div>`;
  }

  function structureStep() {
    const counts = countStructure(draft.structure);
    return `<p class="pick-intro">
      Pick the HDL catalog entries this workspace should carry. The chosen modules, business objects
      and components become its structure tree — only these are loadable and validatable here.
      <b>${plural(counts.components, "component")} selected.</b>
    </p>` + picker.render(library, draft.structure);
  }

  function accessStep() {
    const analysts = store.users.filter((u) => u.role !== "Administrator");
    return `<p class="pick-intro">
      Grant analysts access to this workspace. Administrators reach every workspace by default.
    </p>
    <div class="row-list" style="border:1px solid var(--border);border-radius:var(--radius-md);overflow:hidden;">
      <div class="row-item" style="padding:12px 14px;">
        <div class="row-main">
          <input type="checkbox" class="checkbox" checked disabled style="margin-top:2px;">
          <div><div class="row-title">${esc(store.session.username)}</div>
            <div class="row-meta">Administrator — always has access</div></div>
        </div>
      </div>
      ${analysts.length
        ? analysts
            .map(
              (user) => `<label class="row-item" style="padding:12px 14px;cursor:pointer;">
                <div class="row-main">
                  <input type="checkbox" class="checkbox" style="margin-top:2px;"
                    data-act="toggleMember" data-username="${esc(user.username)}"
                    ${draft.members.includes(user.username) ? "checked" : ""}>
                  <div><div class="row-title">${esc(user.username)}</div>
                    <div class="row-meta">${esc(user.role)} · ${plural(user.workspaces.length, "workspace")} today</div></div>
                </div>
              </label>`
            )
            .join("")
        : `<div class="empty-note">No analyst accounts exist yet.</div>`}
    </div>`;
  }

  function reviewStep() {
    const pod = store.pod(draft.podId);
    const counts = countStructure(draft.structure);
    let html = `<div class="summary-list">
      <div class="summary-row"><span class="k">Workspace</span><span class="v">${esc(draft.name || "—")}</span></div>
      <div class="summary-row"><span class="k">Pod</span><span class="v">${esc(pod.name)} — ${esc(pod.customer)} (${esc(pod.env)})</span></div>
      <div class="summary-row"><span class="k">Endpoint</span><span class="v mono">${esc(pod.url)}</span></div>
      <div class="summary-row"><span class="k">HDL structure</span><span class="v">${counts.modules} modules · ${counts.bos} business objects · ${counts.components} components</span></div>
      <div class="summary-row"><span class="k">Members</span><span class="v">${[store.session.username, ...draft.members].map(userChip).join(" ")}</span></div>
      ${cloning ? `<div class="summary-row"><span class="k">Copied from</span>
        <span class="v">${esc(source.name)} — its rules and attribute settings come too,
        for components you kept</span></div>` : ""}
    </div>`;
    const problems = [];
    if (!draft.name.trim()) problems.push("a name");
    if (!counts.components) problems.push("at least one HDL component");
    if (problems.length) {
      html += `<div class="empty-note" style="padding:18px 0;">Still needs ${problems.join(" and ")}.</div>`;
    }
    return html;
  }

  function body() {
    const steps = [detailsStep, structureStep, accessStep, reviewStep];
    return stepBar() + steps[draft.step - 1]();
  }

  function foot() {
    const back = draft.step === 1
      ? `<button class="btn" data-modal-close>Cancel</button>`
      : `<button class="btn" data-act="back">Back</button>`;
    if (draft.step < 4) {
      return back + `<button class="btn btn-primary" data-act="next">Next</button>`;
    }
    const counts = countStructure(draft.structure);
    const ready = draft.name.trim() && counts.components;
    const label = cloning ? "Create clone" : "Create workspace";
    return back + `<button class="btn btn-primary" data-act="create"${ready ? "" : " disabled"}>${label}</button>`;
  }

  openModal({
    title: cloning ? `Clone ${source.name}` : "New HDL workspace",
    body,
    foot,
    actions: {
      next: () => {
        stash();
        if (draft.step === 1 && !draft.name.trim()) {
          ctx.toast("Give the workspace a name first");
          return;
        }
        if (draft.step === 2 && !countStructure(draft.structure).components) {
          ctx.toast("Select at least one HDL component");
          return;
        }
        draft.step += 1;
        updateModal();
      },
      back: () => {
        stash();
        draft.step -= 1;
        updateModal();
      },
      toggleModule: (el) => { picker.toggleModule(library, draft.structure, el.dataset.module); updateModal(); },
      toggleBo: (el) => { picker.toggleBo(library, draft.structure, el.dataset.module, el.dataset.bo); updateModal(); },
      toggleComponent: (el) => {
        picker.toggleComponent(library, draft.structure, el.dataset.module, el.dataset.bo, el.dataset.component);
        updateModal();
      },
      toggleMember: (el) => {
        const username = el.dataset.username;
        draft.members = draft.members.includes(username)
          ? draft.members.filter((m) => m !== username)
          : [...draft.members, username];
        updateModal();
      },
      create: async () => {
        try {
          const created = await api.createWorkspace({
            name: draft.name,
            podId: draft.podId,
            structure: draft.structure,
            members: draft.members,
            cloneFrom: cloning ? source.id : undefined,
          });
          closeModal();
          store.select({ wsId: created.id, module: null, bo: null, component: null });
          await ctx.reload();
          const copied = created.copied || {};
          toast(cloning && copied.rules
            ? `Cloned "${created.name}" with ${plural(copied.rules, "rule")}`
            : `Workspace "${created.name}" created`);
          ctx.go("workspaces", created.id);
        } catch (err) {
          ctx.toastError(err);
        }
      },
    },
  });
}
