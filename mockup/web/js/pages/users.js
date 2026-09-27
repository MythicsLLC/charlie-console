// Access is granted per workspace; a workspace carries its own pod.

import { darkUsers } from "../views/dark/pages.js";
import { dkPick } from "../views/dark/split.js";
import { esc, value, plural } from "../util.js";
import { api } from "../api.js";
import { openModal, closeModal, confirmModal, updateModal } from "../ui/modal.js";
import { toast } from "../ui/toast.js";

function workspacePicker(store, selected) {
  if (!store.workspaces.length) return `<div class="field-hint">No workspaces exist yet.</div>`;
  return `<div class="row-list" style="border:1px solid var(--border);border-radius:var(--radius-md);overflow:hidden;">
    ${store.workspaces.map((w) => {
      const pod = store.podOf(w);
      return `<label class="row-item" style="padding:11px 14px;cursor:pointer;">
        <div class="row-main">
          <input type="checkbox" class="checkbox" style="margin-top:2px;" data-ws="${w.id}"${selected.includes(w.id) ? " checked" : ""}>
          <div><div class="row-title">${esc(w.name)}</div>
            <div class="row-meta">${esc(pod ? pod.name : "no pod")}</div></div>
        </div>
      </label>`;
    }).join("")}
  </div>`;
}

// Pods an analyst may load lookups and mandatory fields from.
function podPicker(store, selected) {
  if (!store.pods.length) return `<div class="field-hint">No pods exist yet.</div>`;
  return `<div class="row-list" style="border:1px solid var(--border);border-radius:var(--radius-md);overflow:hidden;">
    ${store.pods.map((p) => `<label class="row-item" style="padding:11px 14px;cursor:pointer;">
      <div class="row-main">
        <input type="checkbox" class="checkbox" style="margin-top:2px;" data-pod="${p.id}"${selected.includes(p.id) ? " checked" : ""}>
        <div><div class="row-title">${esc(p.name)} <span class="badge">${esc(p.env)}</span></div>
          <div class="row-meta">${esc(p.customer)}</div></div>
      </div>
    </label>`).join("")}
  </div>`;
}

const checkedIds = (key) =>
  Array.from(document.querySelectorAll(`#modalBody input[data-${key}]`))
    .filter((el) => el.checked)
    .map((el) => Number(el.dataset[key]));
const picked = () => checkedIds("ws");
const pickedPods = () => checkedIds("pod");
const pickedCustomerPods = () => checkedIds("cpod");

// Pods a customer account can see the upload audit for.
function customerPodPicker(store, selected) {
  if (!store.pods.length) return `<div class="field-hint">No pods exist yet.</div>`;
  return `<div class="row-list" style="border:1px solid var(--border);border-radius:var(--radius-md);overflow:hidden;">
    ${store.pods.map((p) => `<label class="row-item" style="padding:11px 14px;cursor:pointer;">
      <div class="row-main">
        <input type="checkbox" class="checkbox" style="margin-top:2px;" data-cpod="${p.id}"${selected.includes(p.id) ? " checked" : ""}>
        <div><div class="row-title">${esc(p.name)} <span class="badge">${esc(p.env)}</span></div>
          <div class="row-meta">${esc(p.customer)}</div></div>
      </div>
    </label>`).join("")}
  </div>`;
}

export default {
  id: "users",
  icon: "▪",
  group: "Administration",
  roles: ["admin"],
  label: () => "Users",
  crumb: () => ["Users"],
  renderDark: darkUsers,

  render(store) {
    return `
      <div class="page-header">
        <div><h1>Users</h1><p>Access is granted per workspace.</p></div>
        <div class="page-actions"><button class="btn btn-primary" data-act="add">+ Add user</button></div>
      </div>
      <div class="panel"><div class="table-wrap"><table class="table">
        <thead><tr><th>User</th><th>Role</th><th>Can open</th><th>Can load from</th><th></th></tr></thead>
        <tbody>
        ${store.users.map((user) => `<tr>
          <td><b>${esc(user.username)}</b></td>
          <td>${esc(user.role)}</td>
          <td>${user.role === "Customer"
            ? `<span class="dim">Upload dashboard:</span> ${(user.customerPods || []).map((id) => { const p = store.pod(id); return esc(p ? p.name : "—"); }).join(", ")}`
            : user.allWorkspaces
            ? '<span class="dim">every workspace</span>'
            : user.workspaces.length
              ? user.workspaces.map((id) => esc(store.workspaceName(id))).join(", ")
              : '<span class="dim">nothing yet</span>'}</td>
          <td>${user.role === "Customer"
            ? '<span class="dim">—</span>'
            : user.allWorkspaces
            ? '<span class="dim">every pod</span>'
            : (user.loadPods || []).length
              ? user.loadPods.map((id) => { const p = store.pod(id); return esc(p ? p.name : "—"); }).join(", ")
              : '<span class="dim">no pods</span>'}</td>
          <td class="right">
            <button class="btn btn-sm" data-act="edit" data-id="${user.id}">Access</button>
            <button class="btn btn-sm btn-danger" data-act="remove" data-id="${user.id}">Delete</button>
          </td>
        </tr>`).join("")}
        </tbody>
      </table></div></div>`;
  },

  actions: {
    dkPick,
    add(el, store, ctx) {
      let role = "Analyst";
      openModal({
        title: "Add user",
        body: () => `
          <div class="form-grid" style="margin-bottom:16px;">
            <div class="form-field"><label for="u_name">Username</label><input id="u_name" placeholder="new.analyst"></div>
            <div class="form-field"><label for="u_role">Role</label>
              <select id="u_role" data-act="role">
                <option${role === "Analyst" ? " selected" : ""}>Analyst</option>
                <option${role === "Administrator" ? " selected" : ""}>Administrator</option>
                <option${role === "Customer" ? " selected" : ""}>Customer</option>
              </select></div>
          </div>
          ${role === "Customer"
            ? `<div class="form-field" style="margin-bottom:8px;"><label>Can see uploads for</label></div>
               <div class="field-hint" style="margin-bottom:8px;">A customer signs in to a dashboard of these pods' uploads —
                 nothing else in the console.</div>
               ${customerPodPicker(store, [])}`
            : `<div class="form-field" style="margin-bottom:8px;"><label>Can open</label></div>
          ${role === "Administrator"
            ? `<div class="field-hint">Administrators can open every workspace, including ones created later.</div>`
            : workspacePicker(store, [])}
          ${role === "Administrator" ? "" : `
            <div class="form-field" style="margin:16px 0 8px;"><label>Can load lookups &amp; mandatory fields from</label></div>
            ${podPicker(store, [])}`}`}`,
        foot: () => `<button class="btn" data-modal-close>Cancel</button>
                     <button class="btn btn-primary" data-act="save">Add user</button>`,
        actions: {
          role: (target) => {
            role = target.value;
            const name = value("u_name");
            updateModal();
            const field = document.getElementById("u_name");
            if (field) field.value = name;
          },
          save: async () => {
            try {
              await api.createUser({
                username: value("u_name"), role,
                workspaces: role === "Analyst" ? picked() : [],
                loadPods: role === "Analyst" ? pickedPods() : [],
                customerPods: role === "Customer" ? pickedCustomerPods() : [],
              });
              closeModal();
              await ctx.reload();
              toast("User added");
            } catch (err) { ctx.toastError(err); }
          },
        },
      });
    },

    edit(el, store, ctx) {
      const user = store.users.find((u) => u.id === Number(el.dataset.id));
      openModal({
        title: `${user.username} — access`,
        body: () => user.role === "Customer"
          ? `<p class="pick-intro">Which pods' uploads <b>${esc(user.username)}</b> can see on their dashboard.</p>`
            + customerPodPicker(store, user.customerPods || [])
          : user.allWorkspaces
          ? `<p class="pick-intro"><b>${esc(user.username)}</b> is an administrator and can open every workspace.</p>`
          : `<p class="pick-intro">Which workspaces <b>${esc(user.username)}</b> may open.</p>` + workspacePicker(store, user.workspaces)
            + `<p class="pick-intro" style="margin-top:16px;">Which pods <b>${esc(user.username)}</b> may load lookups and mandatory fields from.</p>`
            + podPicker(store, user.loadPods || []),
        foot: () => user.allWorkspaces
          ? `<button class="btn btn-primary" data-modal-close>Close</button>`
          : `<button class="btn" data-modal-close>Cancel</button>
             <button class="btn btn-primary" data-act="save">Save</button>`,
        actions: {
          save: async () => {
            try {
              await api.updateUser(user.id, user.role === "Customer"
                ? { customerPods: pickedCustomerPods() }
                : { workspaces: picked(), loadPods: pickedPods() });
              closeModal();
              await ctx.reload();
              toast("Access updated");
            } catch (err) { ctx.toastError(err); }
          },
        },
      });
    },

    remove(el, store, ctx) {
      const user = store.users.find((u) => u.id === Number(el.dataset.id));
      const count = user.allWorkspaces ? store.workspaces.length : user.workspaces.length;
      confirmModal({
        title: "Delete user",
        message: `Remove <b>${esc(user.username)}</b> and their access to ${plural(count, "workspace")}?`,
        confirmLabel: "Delete user",
        danger: true,
        onConfirm: async () => {
          try {
            await api.deleteUser(user.id);
            await ctx.reload();
            toast("User deleted");
          } catch (err) { ctx.toastError(err); }
        },
      });
    },
  },
};
