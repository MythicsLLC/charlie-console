// Writing a rule. Three ways to get the SQL, all producing the same thing:
//
//   Build    pick a column, an operator and a value; combine with AND / OR
//   Describe say it in English and let Claude write it
//   SQL      type it yourself
//
// Whichever route, the result is verified against the component's schema before
// it can be saved.

import { esc } from "../util.js";
import { api } from "../api.js";
import { openModal, updateModal, closeModal } from "../ui/modal.js";
import { toast } from "../ui/toast.js";

const STEPS = ["Rule", "Logic", "Review"];
const MODES = [["build", "Build"], ["describe", "Describe"], ["sql", "SQL"]];

const SCOPES = [
  ["component", "One component"],
  ["common", "Any component"],
];

// existingRule: pass a library rule to edit it in place instead of creating a
// new one — same steps, pre-filled, with the target locked (a rule's scope
// and component don't change after the fact; delete and recreate instead).
export function openRuleWizard(store, ctx, existingRule = null) {
  const library = store.data.catalogLibrary;
  const engines = store.data.aiModels || [];
  const isEdit = !!existingRule;
  const draft = {
    step: 1,
    mode: "build",
    scope: existingRule ? existingRule.scope : "component",
    name: existingRule ? existingRule.name || "" : "",
    module: existingRule && existingRule.scope === "component" ? existingRule.module : store.sel.module,
    bo: existingRule && existingRule.scope === "component" ? existingRule.bo : store.sel.bo,
    component: existingRule && existingRule.scope === "component" ? existingRule.component : store.sel.component,
    // A common rule has no component of its own; this is only what the
    // preview and the verifier run it against.
    previewComponent: existingRule && existingRule.scope === "component" ? existingRule.component : store.sel.component,
    join: existingRule ? existingRule.join || "and" : "and",
    conditions: [],
    // Plain English for whoever reads the library later. Describe mode also
    // hands this to Claude, so there is one field rather than two.
    description: existingRule ? existingRule.description || "" : "",
    sql: "",
    engineId: (engines.find((m) => m.isDefault) || engines[0] || {}).id || null,
    fields: null,
    schema: null,
    result: null,
    verdict: null,
    busy: false,
  };
  if (existingRule) {
    // Which mode to open in mirrors however it was originally produced.
    draft.mode = existingRule.generated_by === "build"
      ? "build"
      : existingRule.generated_by === "claude" || existingRule.generated_by === "heuristic"
        ? "describe"
        : "sql";
  }
  alignTarget();
  if (existingRule) {
    // alignTarget()'s reset() clears sql/conditions before it knows about
    // the rule being edited, so restore them after it runs.
    draft.sql = existingRule.sql || "";
    draft.conditions = (existingRule.conditions || []).map((c) => ({ ...c, values: [...(c.values || ["", ""])] }));
    draft.join = existingRule.join || draft.join;
  }

  /** Snap module -> business object -> component onto real catalog entries. */
  function alignTarget() {
    if (!library[draft.module]) draft.module = Object.keys(library)[0];
    const objects = library[draft.module];
    if (!objects[draft.bo]) draft.bo = Object.keys(objects)[0];
    const components = objects[draft.bo];
    if (!components.includes(draft.component)) draft.component = components[0];
    if (draft.scope === "common") draft.previewComponent = draft.component;
    reset();
  }

  /** A different target, or a different scope, means different columns. */
  function reset() {
    draft.fields = null;
    draft.schema = null;
    draft.conditions = [];
    draft.result = null;
    draft.verdict = null;
    draft.sql = "";
  }

  const targetComponent = () =>
    draft.scope === "common" ? draft.previewComponent : draft.component;

  function stash() {
    for (const [id, key] of [
      ["rb_name", "name"], ["rb_description", "description"],
      ["rb_sql", "sql"], ["rb_engine", "engineId"],
    ]) {
      const el = document.getElementById(id);
      if (el) draft[key] = el.value;
    }
    // Condition values live in their own inputs, addressed by row.
    draft.conditions.forEach((condition, i) => {
      [0, 1].forEach((slot) => {
        const el = document.getElementById(`cond_${i}_${slot}`);
        if (el) condition.values[slot] = el.value;
      });
    });
  }

  async function loadFields() {
    if (draft.fields) return;
    try {
      const component = targetComponent();
      const [fields, schema] = await Promise.all([
        api.sqlFields({ scope: draft.scope, module: draft.module, bo: draft.bo, component }),
        api.getSchema(draft.module, draft.bo, component),
      ]);
      draft.fields = fields;
      draft.schema = schema;
      if (!draft.conditions.length) addCondition();
      if (!draft.sql && draft.scope === "component") {
        draft.sql = `SELECT line_number\nFROM ${schema.stagingTable}`;
      }
      updateModal();
    } catch (err) { ctx.toastError(err); }
  }

  const columnFor = (name) => (draft.fields ? draft.fields.columns.find((c) => c.name === name) : null);
  const operatorFor = (column, id) => (column ? column.operators.find((o) => o.id === id) : null);

  function addCondition() {
    const first = draft.fields.columns[0];
    draft.conditions.push({ column: first.name, operator: first.operators[0].id, values: ["", ""] });
  }

  const options = (values, selected) =>
    values.map((v) => `<option${v === selected ? " selected" : ""}>${esc(v)}</option>`).join("");

  function stepBar() {
    return `<div class="wizard-steps">${STEPS.map((label, i) =>
      `<div class="wizard-step${draft.step >= i + 1 ? " active" : ""}${draft.step > i + 1 ? " done" : ""}">
        <div class="bar"></div><span class="wizard-step-label">${label}</span></div>`).join("")}</div>`;
  }

  // -- step 1 ---------------------------------------------------------------
  function ruleStep() {
    const objects = library[draft.module] || {};
    return `<div class="form-grid">
      <div class="form-field full"><label for="rb_name">Rule name</label>
        <input id="rb_name" value="${esc(draft.name)}" placeholder="Person number required"></div>
      <div class="form-field full"><label for="rb_description">Description</label>
        <textarea id="rb_description" rows="2"
          placeholder="What this checks and why — e.g. Person number must always be present, HDL rejects the record without it">${esc(draft.description)}</textarea>
        <span class="field-hint">Shown wherever the rule appears, so anyone can tell what it is for.</span></div>

      <div class="form-field full"><label>Applies to</label>
        <div class="segmented${isEdit ? " locked" : ""}" style="margin:0;">
          ${SCOPES.map(([id, label]) =>
            `<div class="seg-item${draft.scope === id ? " active" : ""}" data-act="setScope" data-scope="${id}">${label}</div>`).join("")}
        </div>
        ${isEdit ? `<span class="field-hint">What a rule applies to is fixed once it exists — delete and recreate it to change this.</span>` : ""}
      </div>

      ${draft.scope === "component"
        ? `<div class="form-field"><label for="rb_module">Module</label>
             <select id="rb_module" data-act="pickModule"${isEdit ? " disabled" : ""}>${options(Object.keys(library), draft.module)}</select></div>
           <div class="form-field"><label for="rb_bo">Business object</label>
             <select id="rb_bo" data-act="pickBo"${isEdit ? " disabled" : ""}>${options(Object.keys(objects), draft.bo)}</select></div>
           <div class="form-field full"><label for="rb_component">Component</label>
             <select id="rb_component" data-act="pickComponent"${isEdit ? " disabled" : ""}>${options(objects[draft.bo] || [], draft.component)}</select>
             <span class="field-hint">The component decides which table and columns the rule can use.</span></div>`
        : `<div class="form-field full">
             <span class="field-hint">A common rule is written over attribute classes — "any required
               attribute", "any date attribute" — so it fits every component that has them, and its SQL
               is generated per component when it runs.</span></div>`}
    </div>`;
  }

  // -- step 2 ---------------------------------------------------------------
  function conditionRow(condition, index) {
    const column = columnFor(condition.column);
    const operator = operatorFor(column, condition.operator);
    const arity = operator ? operator.arity : 1;
    let inputs = "";
    if (arity === 1) {
      inputs = `<input id="cond_${index}_0" value="${esc(condition.values[0] || "")}" placeholder="value">`;
    } else if (arity === 2) {
      inputs = `<input id="cond_${index}_0" value="${esc(condition.values[0] || "")}" placeholder="from">
                <input id="cond_${index}_1" value="${esc(condition.values[1] || "")}" placeholder="to">`;
    } else if (arity === "list") {
      inputs = `<input id="cond_${index}_0" value="${esc(condition.values[0] || "")}" placeholder="a, b, c">`;
    }
    return `<div class="cond-row">
      <select data-act="setColumn" data-index="${index}">
        ${draft.fields.columns.map((c) =>
          `<option value="${esc(c.name)}"${c.name === condition.column ? " selected" : ""}>${esc(c.attribute)}</option>`).join("")}
      </select>
      <select data-act="setOperator" data-index="${index}">
        ${(column ? column.operators : []).map((o) =>
          `<option value="${esc(o.id)}"${o.id === condition.operator ? " selected" : ""}>${esc(o.label)}</option>`).join("")}
      </select>
      <div class="cond-values">${inputs}</div>
      <button class="icon-btn" data-act="removeCondition" data-index="${index}" title="Remove">✕</button>
    </div>`;
  }

  function buildMode() {
    if (!draft.fields) return `<div class="field-hint">Loading columns…</div>`;
    return `<div class="assist">
      <div class="assist-head"><b>Flag records where</b>
        <div class="join-toggle">
          ${["and", "or"].map((j) =>
            `<button class="join-opt${draft.join === j ? " on" : ""}" data-act="setJoin" data-join="${j}">${j.toUpperCase()}</button>`).join("")}
        </div>
      </div>
      ${draft.conditions.map(conditionRow).join("")}
      <div class="assist-row">
        <button class="btn btn-sm" data-act="addCondition">+ Condition</button>
        <span style="flex:1"></span>
        <button class="btn btn-primary btn-sm" data-act="buildFromConditions">Build the SQL</button>
      </div>
    </div>`;
  }

  function describeMode() {
    const result = draft.result;
    return `<div class="assist">
      <div class="assist-head"><span class="spark">✦</span><b>Write the SQL from the description</b></div>
      <textarea id="rb_description" rows="2"
        placeholder="e.g. Person number must always be present">${esc(draft.description)}</textarea>
      <span class="field-hint">This is the rule's description — editing it here updates it everywhere.</span>
      <div class="assist-row">
        <select id="rb_engine">
          ${engines.map((m) => `<option value="${m.id}"${m.id === draft.engineId ? " selected" : ""}>${esc(m.name)}</option>`).join("")}
        </select>
        <button class="btn btn-primary" data-act="generate"${draft.busy ? " disabled" : ""}>
          ${draft.busy ? "Writing…" : "Write the SQL"}</button>
      </div>
      ${result ? `<div class="assist-out">
        <span class="source-badge ${result.source === "claude" ? "claude" : "heuristic"}">${
          result.source === "claude" ? esc(result.model) : "local"}</span>
        <span class="why"> ${esc(result.explanation)}</span></div>` : ""}
    </div>`;
  }

  function verdictBlock(verdict) {
    if (!verdict) return "";
    if (verdict.errors.length) {
      return `<div class="verdict err"><b>Cannot be saved</b>
        <ul>${verdict.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul></div>`;
    }
    if (verdict.warnings.length) {
      return `<div class="verdict warn"><b>Worth a look</b>
        <ul>${verdict.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></div>`;
    }
    return `<div class="verdict ok"><b>Verified</b>Reads ${esc(verdict.tables.join(", "))} — every table and column exists.</div>`;
  }

  function previewPicker() {
    const all = [];
    for (const [module, objects] of Object.entries(library)) {
      for (const names of Object.values(objects)) for (const n of names) all.push(n);
    }
    return `<div class="form-field full" style="margin-bottom:12px;">
      <label for="rb_preview">Preview against</label>
      <select id="rb_preview" data-act="pickPreview">${options(all, draft.previewComponent)}</select>
      <span class="field-hint">Only to show the SQL — the rule itself is not tied to this component.</span>
    </div>`;
  }

  function logicStep() {
    // A common rule can only be built from classes: English or hand-written SQL
    // would name one component's columns, which is the thing it must not do.
    if (draft.scope === "common") {
      return previewPicker() + buildMode() + sqlBlock();
    }
    return `<div class="segmented" style="margin:0 0 16px;">
      ${MODES.map(([id, label]) =>
        `<div class="seg-item${draft.mode === id ? " active" : ""}" data-act="setMode" data-mode="${id}">${label}</div>`).join("")}
    </div>
    ${draft.mode === "build" ? buildMode() : draft.mode === "describe" ? describeMode() : ""}
    ` + sqlBlock();
  }

  function sqlBlock() {
    const readOnly = draft.scope === "common";
    return `<div class="form-field full">
      <label for="rb_sql">${readOnly
        ? `SQL for ${esc(draft.previewComponent)} — generated from your conditions`
        : "SQL — every row it returns is a finding"}</label>
      <textarea id="rb_sql" class="code-block" rows="8"${readOnly ? " readonly" : ""}>${esc(draft.sql)}</textarea>
    </div>
    ${readOnly ? "" : `<div class="assist-row" style="justify-content:flex-end;">
      <button class="btn btn-sm" data-act="verify">Check it</button>
    </div>`}
    ${verdictBlock(draft.verdict)}
    ${draft.schema ? `<details class="schema-ref">
      <summary>Tables it can use</summary>
      <div class="schema-body">
        ${draft.schema.tables.map((t) => `<div class="schema-table">
          <span class="tname">${esc(t.name)}</span>
          <div class="schema-cols">${t.columns.map((c) => `<span class="col-chip">${esc(c.name)}</span>`).join("")}</div>
        </div>`).join("")}
      </div></details>` : ""}`;
  }

  function reviewStep() {
    return `<div class="summary-list">
      <div class="summary-row"><span class="k">Rule</span><span class="v">${esc(draft.name || "—")}</span></div>
      ${draft.scope === "common"
        ? `<div class="summary-row"><span class="k">Applies to</span>
             <span class="v">any component with the attributes it names</span></div>`
        : `<div class="summary-row"><span class="k">Module</span><span class="v">${esc(draft.module)}</span></div>
           <div class="summary-row"><span class="k">Business object</span><span class="v">${esc(draft.bo)}</span></div>
           <div class="summary-row"><span class="k">Component</span><span class="v">${esc(draft.component)}</span></div>
           <div class="summary-row"><span class="k">Table</span><span class="v mono">${esc(draft.schema ? draft.schema.stagingTable : "—")}</span></div>`}
      <div class="summary-row"><span class="k">Description</span>
        <span class="v">${draft.description ? esc(draft.description) : '<span class="dim">none — worth adding</span>'}</span></div>
    </div>
    ${draft.scope === "common"
      ? `<p class="pick-intro" style="margin-top:14px;">Shown for ${esc(draft.previewComponent)};
           generated afresh for whichever component it is attached to.</p>` : ""}
    <div class="code-block"${draft.scope === "common" ? "" : ' style="margin-top:14px;"'}>${esc(draft.sql)}</div>
    ${verdictBlock(draft.verdict)}
    ${draft.name.trim() ? "" : `<div class="empty-note" style="padding:14px 0;">It still needs a name.</div>`}`;
  }

  const body = () => stepBar() + [ruleStep, logicStep, reviewStep][draft.step - 1]();

  function foot() {
    const back = draft.step === 1
      ? `<button class="btn" data-modal-close>Cancel</button>`
      : `<button class="btn" data-act="back">Back</button>`;
    if (draft.step < 3) return back + `<button class="btn btn-primary" data-act="next">Next</button>`;
    const blocked = draft.scope === "common"
      ? !draft.name.trim() || !draft.conditions.length || !draft.sql.trim()
      : !draft.name.trim() || !draft.sql.trim() || (draft.verdict && draft.verdict.errors.length);
    return back + `<button class="btn btn-primary" data-act="save"${blocked ? " disabled" : ""}>${
      isEdit ? "Save changes" : "Save as draft"}</button>`;
  }

  async function verify() {
    try {
      draft.verdict = await api.verifySql({
        module: draft.module, bo: draft.bo, component: targetComponent(), sql: draft.sql,
      });
    } catch (err) { ctx.toastError(err); }
  }

  openModal({
    title: isEdit ? `Edit ${existingRule.name}` : "New rule",
    body,
    foot,
    actions: {
      next: async () => {
        stash();
        if (draft.step === 1 && !draft.name.trim()) { ctx.toast("Give the rule a name first"); return; }
        draft.step += 1;
        updateModal();
        if (draft.step === 2) loadFields();
        if (draft.step === 3) { await verify(); updateModal(); }
      },
      back: () => { stash(); draft.step -= 1; updateModal(); },
      setScope: (el) => {
        if (isEdit) return;
        stash();
        draft.scope = el.dataset.scope;
        reset();
        updateModal();
      },
      pickModule: (el) => { if (isEdit) return; draft.module = el.value; draft.bo = null; draft.component = null; alignTarget(); updateModal(); },
      pickBo: (el) => { if (isEdit) return; draft.bo = el.value; draft.component = null; alignTarget(); updateModal(); },
      pickComponent: (el) => { if (isEdit) return; draft.component = el.value; alignTarget(); updateModal(); },
      pickPreview: (el) => {
        stash();
        draft.previewComponent = el.value;
        draft.fields = null;
        draft.schema = null;
        updateModal();
        loadFields();
      },
      setMode: (el) => { stash(); draft.mode = el.dataset.mode; updateModal(); },

      // -- condition builder ------------------------------------------------
      setJoin: (el) => { stash(); draft.join = el.dataset.join; updateModal(); },
      addCondition: () => { stash(); addCondition(); updateModal(); },
      removeCondition: (el) => {
        stash();
        draft.conditions.splice(Number(el.dataset.index), 1);
        updateModal();
      },
      setColumn: (el) => {
        stash();
        const condition = draft.conditions[Number(el.dataset.index)];
        condition.column = el.value;
        // The new column may not accept the operator that was chosen.
        const column = columnFor(condition.column);
        if (!operatorFor(column, condition.operator)) condition.operator = column.operators[0].id;
        updateModal();
      },
      setOperator: (el) => {
        stash();
        draft.conditions[Number(el.dataset.index)].operator = el.value;
        updateModal();
      },
      buildFromConditions: async () => {
        stash();
        try {
          const built = await api.buildSql({
            scope: draft.scope,
            module: draft.module, bo: draft.bo, component: targetComponent(),
            join: draft.join, conditions: draft.conditions,
          });
          draft.sql = built.sql;
          draft.verdict = built.verification;
          updateModal();
          toast("SQL built from your conditions");
        } catch (err) { ctx.toastError(err); }
      },

      generate: async () => {
        stash();
        if (!draft.description.trim()) { ctx.toast("Write a description first"); return; }
        draft.busy = true;
        updateModal();
        try {
          const result = await api.generateSql({
            module: draft.module, bo: draft.bo, component: draft.component,
            request: draft.description, engineId: draft.engineId,
          });
          draft.result = result;
          draft.sql = result.sql;
          draft.verdict = result.verification;
          draft.schema = result.schema || draft.schema;
        } catch (err) {
          ctx.toastError(err);
        } finally {
          draft.busy = false;
          updateModal();
        }
      },

      verify: async () => { stash(); await verify(); updateModal(); },

      save: async () => {
        stash();
        try {
          const payload = draft.scope === "common"
            ? { name: draft.name, scope: "common", description: draft.description,
                conditions: draft.conditions, join: draft.join, generated_by: "build" }
            : { name: draft.name, scope: "component",
                module: draft.module, bo: draft.bo, component: draft.component,
                sql: draft.sql, description: draft.description,
                conditions: draft.mode === "build" ? draft.conditions : [],
                join: draft.join,
                generated_by: draft.mode === "describe" && draft.result
                  ? draft.result.source : draft.mode };
          const rule = isEdit
            ? await api.updateRule(existingRule.id, payload)
            : await api.createRule(payload);
          closeModal();
          await ctx.reload();
          toast(isEdit ? `"${rule.name}" updated` : `"${rule.name}" saved as a draft — test it, then it needs approval`);
        } catch (err) { ctx.toastError(err); }
      },
    },
  });
}
