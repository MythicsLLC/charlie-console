import { esc, relTime } from "../util.js";
import { statePill } from "../ui/chips.js";
import { openWorkspaceWizard } from "../wizards/workspace.js";
import { darkOverview } from "../views/dark/pages.js";

export default {
  id: "overview",
  icon: "▦",
  group: null,
  roles: ["admin"],
  label: () => "Overview",
  crumb: () => ["Overview"],
  renderDark: darkOverview,
  fillDark: false,

  render(store) {
    const unconnected = store.pods.filter((p) => !p.oracleUser).length;
    const unused = store.rules.filter((r) => store.ruleUsage(r) === 0).length;

    return `
      <div class="page-header">
        <div><h1>Overview</h1><p>Where things stand across every pod and workspace.</p></div>
        <div class="page-actions"><button class="btn btn-primary" data-act="newWorkspace">+ New workspace</button></div>
      </div>

      <div class="stat-grid">
        <div class="stat-card"><h3>Workspaces</h3><div class="val">${store.workspaces.length}</div></div>
        <div class="stat-card"><h3>Pods</h3><div class="val">${store.pods.length}</div>
          ${unconnected ? `<div class="sub">${unconnected} without credentials</div>` : ""}</div>
        <div class="stat-card"><h3>Rules</h3><div class="val">${store.rules.length}</div>
          ${unused ? `<div class="sub">${unused} unused</div>` : ""}</div>
        <div class="stat-card"><h3>Runs</h3><div class="val">${store.runs.length}</div></div>
      </div>

      <div class="panel">
        <div class="panel-header">
          <div><h2>Recent runs</h2></div>
          <a class="btn btn-sm" href="#/runs">View all</a>
        </div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Run</th><th>Workspace</th><th>Component</th><th>Result</th><th>When</th></tr></thead>
          <tbody>
          ${store.runs.length
            ? store.runs.slice(0, 6).map((run) => `<tr>
                <td class="num">#${run.id}</td>
                <td>${esc(store.workspaceName(run.workspaceId))}</td>
                <td>${esc(run.component)}</td>
                <td>${statePill(run.status)}</td>
                <td class="dim">${esc(relTime(run.at))}</td>
              </tr>`).join("")
            : `<tr><td colspan="5" class="empty-note">Nothing has been validated yet.</td></tr>`}
          </tbody>
        </table></div>
      </div>`;
  },

  actions: {
    newWorkspace(el, store, ctx) {
      openWorkspaceWizard(store, ctx);
    },
  },
};
