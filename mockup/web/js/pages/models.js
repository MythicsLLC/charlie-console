// Which Claude model turns English into SQL, and whether it can actually run.

import { darkModels } from "../views/dark/pages.js";
import { dkPick } from "../views/dark/split.js";
import { esc } from "../util.js";
import { api } from "../api.js";
import { toast } from "../ui/toast.js";

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export default {
  id: "models",
  icon: "✦",
  group: "Administration",
  roles: ["admin"],
  label: () => "AI assistant",
  crumb: () => ["AI assistant"],
  renderDark: darkModels,

  render(store) {
    const cap = store.data.aiCapability || {};
    return `
      <div class="page-header"><div>
        <h1>AI assistant</h1>
        <p>Turns plain English into verified SQL.</p>
      </div></div>

      <div class="panel">
        <div class="panel-header">
          <div><h2>Status</h2><p>${esc(cap.note || "")}</p></div>
          <span class="pill ${cap.ready ? "success" : "warning"}"><span class="pill-dot"></span>${
            cap.ready ? "Claude available" : "Local fallback"}</span>
        </div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Needs</th><th>State</th><th>How to get it</th></tr></thead>
          <tbody>
            <tr><td><b>anthropic SDK</b></td>
              <td>${cap.sdk ? "Installed" : '<span class="dim">Missing</span>'}</td>
              <td class="mono dim">pip3 install anthropic</td></tr>
            <tr><td><b>Credential</b></td>
              <td>${cap.apiKey ? "Found" : '<span class="dim">Not set</span>'}</td>
              <td class="mono dim">export ANTHROPIC_API_KEY=… · ant auth login</td></tr>
          </tbody>
        </table></div>
        ${cap.lastError ? `<div class="verdict err" style="margin:0 22px 18px;">${esc(cap.lastError)}</div>` : ""}
      </div>

      <div class="panel">
        <div class="panel-header"><div><h2>Models</h2><p>The active model writes the SQL.</p></div></div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Model</th><th>Good for</th><th>Effort</th><th></th></tr></thead>
          <tbody>
          ${store.data.aiModels.map((model) => `<tr>
            <td><b>${esc(model.name)}</b><br><span class="mono dim">${esc(model.modelId)}</span></td>
            <td>${esc(model.role)}</td>
            <td>${model.modelId.startsWith("claude-haiku")
              ? '<span class="dim">—</span>'
              : `<select class="tree-select" style="margin:0;width:auto;padding:5px 8px;"
                   data-act="effort" data-id="${esc(model.id)}">
                   ${EFFORTS.map((e) => `<option${e === model.effort ? " selected" : ""}>${e}</option>`).join("")}
                 </select>`}</td>
            <td class="right">${model.isDefault
              ? '<span class="pill success"><span class="pill-dot"></span>Active</span>'
              : `<button class="btn btn-sm" data-act="activate" data-id="${esc(model.id)}">Use this</button>`}</td>
          </tr>`).join("")}
          </tbody>
        </table></div>
        <div class="tab-note">
          Generated SQL is checked against the component's schema before it can be saved: unknown tables and
          anything that writes are rejected. Without a credential a local template generator stands in.
        </div>
      </div>`;
  },

  actions: {
    dkPick,
    async activate(el, store, ctx) {
      await api.updateModel(el.dataset.id, { isDefault: true });
      await ctx.reload();
      toast("Active model changed");
    },
    async effort(el, store, ctx) {
      await api.updateModel(el.dataset.id, { effort: el.value });
      await ctx.reload();
      toast(`Effort set to ${el.value}`);
    },
  },
};
