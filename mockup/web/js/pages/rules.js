// The rule library. A rule is a name, a target component and some SQL.
// Workspaces pick up the ones they need from their own Rules tab.

import { splitView, detailHead, facts, pick, chosen, dkPick } from "../views/dark/split.js";
import { esc, value, plural } from "../util.js";
import { userChip, statePill } from "../ui/chips.js";
import { api } from "../api.js";
import { openModal, updateModal, closeModal, confirmModal } from "../ui/modal.js";
import { openRuleWizard } from "../wizards/rule.js";
import { toast } from "../ui/toast.js";

const STATE_LABEL = { draft: "Draft", configured: "Configured", approved: "Approved" };

let filter = "all";

// ------------------------------------------------------ dark: list + detail
function rulesShown(store) {
  if (filter === "all") return store.rules;
  if (filter === "common") return store.rules.filter((r) => r.scope === "common");
  if (["draft", "configured", "approved"].includes(filter)) return store.rules.filter((r) => r.status === filter);
  return store.rules.filter((r) => r.component === filter);
}

function renderDark(store) {
  const components = [...new Set(store.rules.map((r) => r.component).filter(Boolean))].sort();
  const rules = rulesShown(store);
  const rule = pick(rules, chosen("rules"));
  const dotFor = (r) => (r.status === "approved" ? "ok" : r.status === "configured" ? "warn" : "");
  const items = rules.map((r) => ({
    act: "dkPick", data: { page: "rules", id: r.id }, active: rule && r.id === rule.id, dot: dotFor(r),
    title: esc(r.name), sub: r.scope === "common" ? "Any component" : esc(r.component),
    meta: esc(STATE_LABEL[r.status] || r.status),
  }));
  const filterSelect = `<select class="tree-select" data-act="filter" aria-label="Show">
    <option value="all"${filter === "all" ? " selected" : ""}>Everything</option>
    <option value="common"${filter === "common" ? " selected" : ""}>Common rules</option>
    <option value="draft"${filter === "draft" ? " selected" : ""}>Draft</option>
    <option value="configured"${filter === "configured" ? " selected" : ""}>Awaiting approval</option>
    <option value="approved"${filter === "approved" ? " selected" : ""}>Approved</option>
    ${components.map((c) => `<option value="${esc(c)}"${c === filter ? " selected" : ""}>${esc(c)}</option>`).join("")}
  </select>`;
  let detail = `<div class="dk-empty">Pick a rule.</div>`;
  if (rule) {
    const usage = store.ruleUsage(rule);
    const primary = store.isAdmin && rule.status === "configured"
      ? `<button class="btn btn-primary" data-act="approve" data-id="${rule.id}">Approve</button>`
      : rule.status !== "approved"
        ? `<button class="btn btn-primary" data-act="test" data-id="${rule.id}">Test</button>` : "";
    detail = `${detailHead({
        kicker: rule.scope === "common" ? "Common rule" : `${esc(rule.module)} › ${esc(rule.bo)}`,
        title: esc(rule.name),
        sub: esc(rule.description || "No description"),
        actions: primary,
      })}
      ${facts([
        ["Status", statePill(STATE_LABEL[rule.status] || rule.status)],
        ["Applies to", rule.scope === "common" ? "Any component" : `<span class="mono">${esc(rule.component)}</span>`],
        ["Used", usage ? plural(usage, "time") : `<span class="dim">Not used yet</span>`],
        ["Written by", userChip(rule.created_by)],
        rule.review_note && rule.status !== "approved" ? ["Sent back", `${esc(rule.reviewed_by)}: ${esc(rule.review_note)}`] : null,
      ])}
      <section class="dk-card"><h3 class="dk-section-title">SQL</h3>
        <div class="code-block">${esc(rule.sql || "-- no SQL captured")}</div></section>
      <div class="dk-actions-row">
        ${store.isAdmin && rule.status === "configured" ? `<button class="btn" data-act="reject" data-id="${rule.id}">Send back</button>` : ""}
        ${store.canEditRule(rule) ? `<button class="btn" data-act="describe" data-id="${rule.id}">Edit</button>` : ""}
        <button class="btn" data-act="inspect" data-id="${rule.id}">Preview SQL for a component</button>
        ${rule.scope === "common" || !store.canEditRule(rule) ? ""
          : `<button class="btn btn-danger" data-act="remove" data-id="${rule.id}">Delete</button>`}
      </div>`;
  }
  const waiting = store.rules.filter((r) => r.status === "configured").length;
  return splitView({
    title: "Rule library",
    intro: store.isAdmin && waiting ? `${plural(waiting, "rule")} awaiting approval.` : "Tested and approved before use.",
    tools: `<button class="btn btn-sm btn-primary" data-act="new">New</button>`,
    filter: filterSelect,
    groups: [{ items }],
    empty: "No rules match.",
    detail,
  });
}

export default {
  id: "rules",
  icon: "⚙",
  group: "Libraries",
  roles: ["admin", "analyst"],
  label: () => "Rule library",
  crumb: () => ["Rule library"],
  renderDark,

  render(store) {
    const components = [...new Set(store.rules.map((r) => r.component).filter(Boolean))].sort();
    const rules = filter === "all"
      ? store.rules
      : filter === "common"
        ? store.rules.filter((r) => r.scope === "common")
        : ["draft", "configured", "approved"].includes(filter)
          ? store.rules.filter((r) => r.status === filter)
          : store.rules.filter((r) => r.component === filter);
    const waiting = store.rules.filter((r) => r.status === "configured").length;

    return `
      <div class="page-header">
        <div><h1>Rule library</h1>
          <p>Checks that run before data loads. Tested and approved before use.${
            store.isAdmin && waiting ? ` <b>${waiting} awaiting approval.</b>` : ""}</p></div>
        <div class="page-actions">
          <select class="tree-select" style="margin:0;width:auto;min-width:180px;" data-act="filter">
            <option value="all"${filter === "all" ? " selected" : ""}>Everything</option>
            <option value="common"${filter === "common" ? " selected" : ""}>Common rules</option>
            <option value="draft"${filter === "draft" ? " selected" : ""}>Draft</option>
            <option value="configured"${filter === "configured" ? " selected" : ""}>Awaiting approval</option>
            <option value="approved"${filter === "approved" ? " selected" : ""}>Approved</option>
            ${components.map((c) => `<option value="${esc(c)}"${c === filter ? " selected" : ""}>${esc(c)}</option>`).join("")}
          </select>
          <button class="btn btn-primary" data-act="new">+ New rule</button>
        </div>
      </div>
      <div class="panel"><div class="row-list">
      ${rules.length
        ? rules.map((rule) => {
            const usage = store.ruleUsage(rule);
            return `<div class="row-item">
              <div class="row-main"><div>
                <div class="row-title">${esc(rule.name)}
                  ${rule.scope === "common" ? '<span class="tag">common</span>' : ""}
                  ${statePill(STATE_LABEL[rule.status] || rule.status)}</div>
                <div class="row-meta">${esc(rule.description || "No description")}</div>
                <div class="row-meta">
                  ${rule.scope === "common"
                    ? "any component"
                    : `${esc(rule.module)} › ${esc(rule.bo)} › <span class="mono">${esc(rule.component)}</span>`} ·
                  ${usage ? `used ${plural(usage, "time")}` : '<span class="dim">not used yet</span>'} ·
                  ${userChip(rule.created_by)}
                </div>
                ${rule.review_note && rule.status !== "approved"
                  ? `<div class="row-meta review-note">Sent back by ${esc(rule.reviewed_by)}: ${esc(rule.review_note)}</div>`
                  : ""}
              </div></div>
              <div class="row-actions">
                ${rule.status !== "approved"
                  ? `<button class="btn btn-sm" data-act="test" data-id="${rule.id}">Test</button>` : ""}
                ${store.isAdmin && rule.status === "configured"
                  ? `<button class="btn btn-sm btn-primary" data-act="approve" data-id="${rule.id}">Approve</button>
                     <button class="btn btn-sm" data-act="reject" data-id="${rule.id}">Send back</button>` : ""}
                ${store.canEditRule(rule)
                  ? `<button class="btn btn-sm" data-act="describe" data-id="${rule.id}">Edit</button>` : ""}
                <button class="btn btn-sm" data-act="inspect" data-id="${rule.id}">SQL</button>
                ${rule.scope === "common" || !store.canEditRule(rule)
                  ? ""
                  : `<button class="btn btn-sm btn-danger" data-act="remove" data-id="${rule.id}">Delete</button>`}
              </div>
            </div>`;
          }).join("")
        : `<div class="empty-note">No rules yet.<br><button class="btn btn-primary" data-act="new">+ New rule</button></div>`}
      </div></div>`;
  },

  actions: {
    dkPick,
    filter(el, store, ctx) { filter = el.value; ctx.rerender(); },
    new(el, store, ctx) { openRuleWizard(store, ctx); },

    async test(el, store, ctx) {
      const rule = store.rules.find((r) => r.id === Number(el.dataset.id));
      el.disabled = true;
      try {
        const result = await api.testRule(rule.id);
        await ctx.reload();
        openModal({
          title: `${rule.name} — test run`,
          body: () => `
            <div class="verdict ${result.ok ? "ok" : "err"}"><b>${result.ok ? "Ran" : "Did not run"}</b>${esc(result.message)}</div>
            ${result.ok && result.status === "configured"
              ? `<p class="pick-intro">Now awaiting approval — an administrator has to approve it
                   before a workspace can use it.</p>` : ""}
            <div class="code-block">${esc(result.sql)}</div>`,
          foot: () => `<button class="btn btn-primary" data-modal-close>Close</button>`,
        });
      } catch (err) { ctx.toastError(err); }
      finally { el.disabled = false; }
    },

    async approve(el, store, ctx) {
      try {
        const rule = await api.approveRule(Number(el.dataset.id));
        await ctx.reload();
        toast(`"${rule.name}" approved — workspaces can use it now`);
      } catch (err) { ctx.toastError(err); }
    },

    reject(el, store, ctx) {
      const rule = store.rules.find((r) => r.id === Number(el.dataset.id));
      openModal({
        title: `Send back ${rule.name}`,
        body: () => `<div class="form-field full">
          <label for="rj_note">What needs changing?</label>
          <textarea id="rj_note" rows="3" placeholder="e.g. Blank strings slip through — use btrim"></textarea>
          <span class="field-hint">Goes back to ${esc(rule.created_by)} as a draft with this note.</span>
        </div>`,
        foot: () => `<button class="btn" data-modal-close>Cancel</button>
                     <button class="btn btn-primary" data-act="send">Send back</button>`,
        actions: {
          send: async () => {
            try {
              await api.rejectRule(rule.id, value("rj_note"));
              closeModal();
              await ctx.reload();
              toast("Sent back to its author");
            } catch (err) { ctx.toastError(err); }
          },
        },
      });
    },

    // Reopens the same wizard used to create the rule, pre-filled, so editing
    // has every option creation does rather than just name/description.
    describe(el, store, ctx) {
      const rule = store.rules.find((r) => r.id === Number(el.dataset.id));
      openRuleWizard(store, ctx, rule);
    },
    async inspect(el, store, ctx) {
      const rule = store.rules.find((r) => r.id === Number(el.dataset.id));

      if (rule.scope === "common") {
        // A common rule has no stored SQL: it is generated per component, so
        // the preview lets you see it against whichever one you like.
        let preview;
        try {
          preview = await api.previewRule(rule.id);
        } catch (err) { ctx.toastError(err); return; }
        openModal({
          title: rule.name,
          body: () => `
            <p class="pick-intro">${esc(rule.description || "")} — generated for the component you pick,
              from its own attributes. Fits ${plural(preview.components.length, "component")}.</p>
            <div class="form-field full" style="margin-bottom:12px;">
              <label for="prev_component">Preview against</label>
              <select id="prev_component" data-act="pick">
                ${preview.components.map((c) =>
                  `<option${c === preview.component ? " selected" : ""}>${esc(c)}</option>`).join("")}
              </select>
            </div>
            <div class="code-block">${esc(preview.sql || "-- not applicable to this component")}</div>`,
          foot: () => `<button class="btn btn-primary" data-modal-close>Close</button>`,
          actions: {
            pick: async (target) => {
              try {
                preview = await api.previewRule(rule.id, target.value);
                updateModal();
              } catch (err) { ctx.toastError(err); }
            },
          },
        });
        return;
      }

      openModal({
        title: rule.name,
        body: () => `
          <p class="pick-intro">Module <b>${esc(rule.module)}</b> › ${esc(rule.bo)} ›
            Component <b>${esc(rule.component)}</b>${rule.description ? ` — ${esc(rule.description)}` : ""}</p>
          <div class="code-block">${esc(rule.sql || "-- no SQL captured")}</div>`,
        foot: () => `<button class="btn btn-primary" data-modal-close>Close</button>`,
      });
    },
    remove(el, store, ctx) {
      const rule = store.rules.find((r) => r.id === Number(el.dataset.id));
      const usage = store.ruleUsage(rule);
      confirmModal({
        title: "Delete rule",
        message: `Delete <b>${esc(rule.name)}</b>?${usage ? ` It is used in ${plural(usage, "workspace")} and will stop applying there.` : ""}`,
        confirmLabel: "Delete rule",
        danger: true,
        onConfirm: async () => {
          await api.deleteRule(rule.id);
          await ctx.reload();
          toast("Rule deleted");
        },
      });
    },
  },
};
