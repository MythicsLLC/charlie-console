// One page, two states. With no workspace in the URL it lists them; with
// `#/workspaces/3` it shows that workspace. The detail half lives in
// views/workspaceDetail.js so this file stays about the list.

import { esc, countStructure, plural } from "../util.js";
import { api } from "../api.js";
import { podChip } from "../ui/chips.js";
import { openModal, confirmModal } from "../ui/modal.js";
import { openWorkspaceWizard } from "../wizards/workspace.js";
import { openStructureEditor } from "../wizards/structure.js";
import { detail, crumb as detailCrumb } from "../views/workspaceDetail.js";
import { toast } from "../ui/toast.js";
import { darkWorkspaces } from "../views/dark/pages.js";
import { dkPick } from "../views/dark/split.js";
import { mountWorkbench } from "../views/dark/workbench.js";
import { setBoView } from "../views/boScreen.js";

/** The workspace named by the URL, when it names one this account can open. */
function opened(store) {
  const id = Number(store.route.param);
  return id ? store.workspace(id) : null;
}

export default {
  id: "workspaces",
  icon: "▣",
  group: "Workspace",
  roles: ["admin", "analyst"],
  label: (store) => (store.isAdmin ? "Workspaces" : "My workspaces"),
  // Only the opened workspace pins itself to the viewport; the list scrolls.
  fill: (store) => !!opened(store),
  crumb(store) {
    return opened(store) ? detailCrumb(store) : [store.isAdmin ? "Workspaces" : "My workspaces"];
  },

  render(store, ctx) {
    const workspace = opened(store);
    if (workspace) {
      // Keep the tree selection pointed at whatever the URL opened.
      if (store.sel.wsId !== workspace.id) {
        setBoView(false);
      store.select({ wsId: workspace.id, module: null, bo: null, component: null });
      }
      return detail.render(store, ctx);
    }
    return `
      <div class="page-header">
        <div>
          <h1>${store.isAdmin ? "Workspaces" : "My workspaces"}</h1>
          <p>${store.isAdmin
            ? "Each pairs a pod with part of the HDL catalog."
            : "Open one to start working."}</p>
        </div>
        ${store.isAdmin
          ? `<div class="page-actions"><button class="btn btn-primary" data-act="new">+ New workspace</button></div>`
          : ""}
      </div>
      <div class="panel"><div class="row-list">
      ${store.workspaces.length
        ? store.workspaces.map((workspace) => {
            const pod = store.podOf(workspace);
            const counts = countStructure(workspace.structure);
            const rules = store.appliedRules(workspace.id).length;
            return `<div class="row-item">
              <div class="row-main"><div>
                <div class="row-title">${esc(workspace.name)} ${podChip(pod)}</div>
                <div class="row-meta">
                  ${pod ? `${esc(pod.customer)} · ${esc(pod.env)} · ` : ""}
                  ${plural(counts.components, "component")} · ${plural(rules, "rule")}
                </div>
              </div></div>
              <div class="row-actions">
                <button class="btn btn-sm" data-act="structure" data-id="${workspace.id}">${
                  store.isAdmin ? "Edit structure" : "Structure"}</button>
                ${store.isAdmin
                  ? `<button class="btn btn-sm" data-act="clone" data-id="${workspace.id}">Clone</button>`
                  : ""}
                <a class="btn btn-sm btn-primary" href="#/workspaces/${workspace.id}">Open</a>
                ${store.isAdmin
                  ? `<button class="btn btn-sm btn-danger" data-act="remove" data-id="${workspace.id}">Delete</button>`
                  : ""}
              </div>
            </div>`;
          }).join("")
        : `<div class="empty-note">${store.isAdmin
             ? `No workspaces yet.<br><button class="btn btn-primary" data-act="new">+ New workspace</button>`
             : "Nothing has been assigned to you yet. Ask an administrator for access."}</div>`}
      </div></div>`;
  },

  renderDark(store, ctx) {
    const workspace = opened(store);
    if (!workspace) return darkWorkspaces(store);
    if (store.sel.wsId !== workspace.id) {
      setBoView(false);
      store.select({ wsId: workspace.id, module: null, bo: null, component: null });
    }
    return detail.renderDark(store, ctx);
  },
  mountDark: (content) => mountWorkbench(content),

  // The list's own actions, plus everything the detail view needs.
  contextActions: { ...detail.contextActions },

  actions: {
    ...detail.actions,

    dkPick,
    new(el, store, ctx) { openWorkspaceWizard(store, ctx); },
    clone(el, store, ctx) {
      openWorkspaceWizard(store, ctx, store.workspace(Number(el.dataset.id)));
    },
    structure(el, store, ctx) {
      const workspace = store.workspace(Number(el.dataset.id));
      if (store.isAdmin) {
        openStructureEditor(store, ctx, workspace);
        return;
      }
      openModal({
        title: `${workspace.name} — structure`,
        body: () => Object.keys(workspace.structure).map((module) => `
          <div class="pick-group">
            <div class="pick-head"><span>${esc(module)}</span></div>
            <div class="pick-body">
              ${Object.keys(workspace.structure[module]).map((bo) => `
                <div class="pick-bo-head" style="cursor:default;"><span>${esc(bo)}</span></div>
                <div class="pick-comps" style="padding-left:14px;">
                  ${workspace.structure[module][bo].map((c) => `<span class="pick-comp">${esc(c)}</span>`).join("")}
                </div>`).join("")}
            </div>
          </div>`).join(""),
        foot: () => `<button class="btn btn-primary" data-modal-close>Close</button>`,
      });
    },
    remove(el, store, ctx) {
      const workspace = store.workspace(Number(el.dataset.id));
      confirmModal({
        title: "Delete workspace",
        message: `Delete <b>${esc(workspace.name)}</b>? Its run history goes with it and members lose access. Library rules are untouched.`,
        confirmLabel: "Delete workspace",
        danger: true,
        onConfirm: async () => {
          await api.deleteWorkspace(workspace.id);
          store.sel = { wsId: null, module: null, bo: null, component: null };
          await ctx.reload();
          toast("Workspace deleted");
        },
      });
    },
  },
};
