import { darkRuns } from "../views/dark/pages.js";
import { dkPick } from "../views/dark/split.js";
import { esc, relTime, plural } from "../util.js";
import { userChip, statePill } from "../ui/chips.js";
import { openModal } from "../ui/modal.js";

export function runDetail(run) {
  const head = run.status === "Passed"
    ? `<span class="ok">✓ ${run.records} records checked, nothing flagged.</span>`
    : `<span class="bad">✕ ${run.records} records checked.</span>`;
  const lines = run.results.length
    ? run.results
        .map((r) => `\n${r.status === "Passed" ? '<span class="ok">  pass</span>' : '<span class="bad">  fail</span>'}  ${esc(r.rule)}\n        ${esc(r.message)}`)
        .join("")
    : `\n<span class="dim2">  No approved, active rules ran for this component.</span>`;
  return `<div class="code-block">${head}\n${lines}</div>`;
}

export default {
  id: "runs",
  icon: "◷",
  group: "Workspace",
  roles: ["admin", "analyst"],
  label: () => "Run history",
  crumb: () => ["Run history"],
  renderDark: darkRuns,

  render(store) {
    const admin = store.isAdmin;
    return `
      <div class="page-header"><div>
        <h1>Run history</h1>
        <p>${admin ? "Every validation run, newest first." : "Your validation runs."}</p>
      </div></div>
      <div class="panel"><div class="table-wrap"><table class="table">
        <thead><tr>
          <th>Run</th><th>Workspace</th><th>Component</th><th>Result</th>
          ${admin ? "<th>By</th>" : ""}<th>When</th><th></th>
        </tr></thead>
        <tbody>
        ${store.runs.length
          ? store.runs.map((run) => {
              const flagged = (run.results || []).reduce((n, r) => n + (r.findings || 0), 0);
              return `<tr>
                <td class="num">#${run.id}</td>
                <td>${esc(store.workspaceName(run.workspaceId))}</td>
                <td>${esc(run.component)}</td>
                <td>${statePill(run.status)}${flagged ? ` <span class="dim">${plural(flagged, "finding")}</span>` : ""}</td>
                ${admin ? `<td>${userChip(run.executed_by)}</td>` : ""}
                <td class="dim">${esc(relTime(run.at))}</td>
                <td class="right"><button class="btn btn-sm" data-act="inspect" data-id="${run.id}">Detail</button></td>
              </tr>`;
            }).join("")
          : `<tr><td colspan="${admin ? 7 : 6}" class="empty-note">No runs recorded yet.</td></tr>`}
        </tbody>
      </table></div></div>`;
  },

  actions: {
    dkPick,
    inspect(el, store) {
      const run = store.runs.find((r) => r.id === Number(el.dataset.id));
      openModal({
        title: `Run #${run.id} — ${esc(run.component)}`,
        body: () => runDetail(run),
        foot: () => `<button class="btn btn-primary" data-modal-close>Close</button>`,
      });
    },
  },
};
