// Client-side cache of whatever the server decided this account may see,
// plus the current tree selection.

import { api } from "./api.js";

export const store = {
  data: null,
  sel: { wsId: null, module: null, bo: null, component: null },
  route: { id: "", param: null },

  async refresh() {
    this.data = await api.getState();
    this.normalize();
    return this.data;
  },

  get session() {
    return this.data ? this.data.session : { username: "", role: "", isAdmin: false };
  },
  /** A customer account: sees only its own pods' upload dashboard. */
  get isCustomer() {
    return this.session.role === "Customer";
  },

  get isAdmin() {
    return this.session.isAdmin;
  },
  get workspaces() {
    return this.data ? this.data.workspaces : [];
  },
  get pods() {
    return this.data ? this.data.pods : [];
  },
  get rules() {
    return this.data ? this.data.rules : [];
  },
  get runs() {
    return this.data ? this.data.runs : [];
  },
  get users() {
    return this.data ? this.data.users : [];
  },

  pod(id) {
    return this.pods.find((p) => p.id === id) || null;
  },
  workspace(id) {
    return this.workspaces.find((w) => w.id === id) || null;
  },
  podOf(workspace) {
    return workspace ? this.pod(workspace.podId) : null;
  },
  workspaceName(id) {
    const workspace = this.workspace(id);
    return workspace ? workspace.name : "—";
  },

  /** The workspace currently open in the 3-pane view. */
  activeWorkspace() {
    if (!this.workspaces.length) return null;
    return this.workspace(this.sel.wsId) || this.workspaces[0];
  },

  get assignments() {
    return this.data ? this.data.ruleAssignments || [] : [];
  },

  componentsIn(workspace) {
    const out = new Set();
    for (const objects of Object.values(workspace.structure)) {
      for (const names of Object.values(objects)) names.forEach((n) => out.add(n));
    }
    return out;
  },

  /** What is attached to a component here, as {rule, assignment, isActive}.
   *  The assignment carries the SQL that will actually run, which for a common
   *  rule was generated from this component's own schema. */
  appliedRules(workspaceId, component) {
    const byId = new Map(this.rules.map((r) => [r.id, r]));
    return this.assignments
      .filter((a) => a.workspaceId === workspaceId && (!component || a.component === component))
      .map((assignment) => {
        const rule = byId.get(assignment.ruleId);
        return rule ? { rule, assignment, isActive: assignment.isActive } : null;
      })
      .filter(Boolean);
  },

  /** How many workspaces a library rule is in force in. */
  /** Authors manage their own rules until approval; admins manage any. */
  canEditRule(rule) {
    if (this.isAdmin) return true;
    return rule.created_by === this.session.username && rule.status !== "approved";
  },

  /** How many places a library rule is in use. */
  ruleUsage(rule) {
    return this.assignments.filter((a) => a.ruleId === rule.id).length;
  },
  runsFor(workspaceId, component) {
    return this.runs.filter(
      (r) => r.workspaceId === workspaceId && (!component || r.component === component)
    );
  },
  /** Catalog defaults for a component, with a workspace's overrides layered
   *  on top — the active workspace unless the caller names a specific one
   *  (needed anywhere a component is reached without that workspace open,
   *  such as the cross-workspace cloud-upload queue). */
  attributesFor(component, workspace) {
    const table = (this.data && this.data.attributes) || {};
    const base = table[component] || table._default || [];
    const ws = workspace || this.activeWorkspace();
    const overrides = (ws && ws.attributeOverrides && ws.attributeOverrides[component]) || {};
    return base.map((attr) => ({ ...attr, ...(overrides[attr.name] || {}) }));
  },

  /** Keep module/bo/component pointing at something that still exists. */
  normalize() {
    const workspace = this.activeWorkspace();
    if (!workspace) {
      this.sel = { wsId: null, module: null, bo: null, component: null };
      return;
    }
    this.sel.wsId = workspace.id;
    const structure = workspace.structure;
    if (!structure[this.sel.module]) this.sel.module = Object.keys(structure)[0] || null;
    if (!this.sel.module) return;

    const objects = structure[this.sel.module];
    if (!objects[this.sel.bo]) this.sel.bo = Object.keys(objects)[0] || null;
    if (!this.sel.bo) return;

    const components = objects[this.sel.bo];
    if (!components.includes(this.sel.component)) this.sel.component = components[0] || null;
  },

  select(patch) {
    Object.assign(this.sel, patch);
    this.normalize();
  },
};
