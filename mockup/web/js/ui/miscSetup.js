// The Miscellaneous setup dialog for one pod: the action codes for hire,
// rehire, termination and global transfer, then the rule-based status mapping.
// The draft can be exported to JSON and imported back; nothing is saved until
// Save. It is opened from a pod's own card, so it always belongs to that pod.

import { esc, relTime, byId } from "../util.js";
import { api } from "../api.js";
import { openModal, updateModal, closeModal } from "./modal.js";
import { toast } from "./toast.js";
import {
  CODE_GROUPS, MAX_RULES, SetupError, parseCodes, blankSetup, normalizeSetup, toExport, summarize,
} from "../miscSetupData.js";

const STEPS = ["Action codes", "Status mapping"];

const blankRule = () => ({ ifActionCodes: [], then: "" });

/** The form always shows at least one rule row. */
function withRow(setup) {
  if (!setup.statusMapping.rules.length) setup.statusMapping.rules.push(blankRule());
  return setup;
}

function draftFor(pod) {
  try {
    return withRow(pod && pod.miscSetup ? normalizeSetup(pod.miscSetup) : blankSetup());
  } catch (err) {
    return withRow(blankSetup());
  }
}

function downloadJson(fileName, value) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

export function openMiscSetup(store, ctx, podId) {
  if (!store.pod(podId)) return;

  const state = { step: 1, lastRule: 0 };
  const pod = () => store.pod(podId);
  let current = draftFor(pod());
  const draft = () => current;

  /** The inputs are the source of truth while typing, so read them before any re-render. */
  function stash() {
    const d = draft();
    if (state.step === 1) {
      for (const { key } of CODE_GROUPS) {
        const input = byId(`ms_${key}`);
        if (input) d.actionCodes[key] = parseCodes(input.value);
      }
      return;
    }
    d.statusMapping.rules.forEach((rule, i) => {
      const codes = byId(`ms_codes_${i}`);
      const then = byId(`ms_then_${i}`);
      if (codes) rule.ifActionCodes = parseCodes(codes.value);
      if (then) rule.then = then.value.trim();
    });
    const other = byId("ms_else");
    if (other) d.statusMapping.else = other.value.trim();
  }

  const repaint = () => {
    updateModal();
  };

  function header() {
    const saved = pod().miscSetup;
    return `
      <div class="ms-pod">
        <div class="row-title"><b>${esc(pod().name)}</b> <span class="badge">${esc(pod().env)}</span>
          <span class="dim">${esc(pod().customer)}</span></div>
        <span class="field-hint">${saved
          ? `Saved ${esc(relTime(saved.updated_at))} by ${esc(saved.updated_by)}.`
          : "Nothing saved for this pod yet."}</span>
      </div>
      <div class="wizard-steps">${STEPS.map((label, i) =>
        `<button class="wizard-step${state.step >= i + 1 ? " active" : ""}${state.step > i + 1 ? " done" : ""}"
           data-act="goStep" data-step="${i + 1}"${state.step === i + 1 ? ' aria-current="step"' : ""}>
           <div class="bar"></div><span class="wizard-step-label">${i + 1}. ${label}</span></button>`).join("")}</div>`;
  }

  function codesStep() {
    const d = draft();
    return `<p class="pick-intro">Enter the action codes your instance uses for each event. Separate several codes with commas.</p>
      <div class="form-grid">${CODE_GROUPS.map(({ key, label, placeholder }) => `<div class="form-field">
        <label for="ms_${key}">${label}</label>
        <input id="ms_${key}" value="${esc(d.actionCodes[key].join(", "))}" placeholder="${placeholder}" autocomplete="off">
      </div>`).join("")}</div>`;
  }

  function mappingStep() {
    const d = draft();
    const rules = d.statusMapping.rules;
    const known = [];
    for (const { key, label } of CODE_GROUPS) {
      for (const code of d.actionCodes[key]) {
        if (!known.some((k) => k.code === code)) known.push({ code, label });
      }
    }
    return `<p class="pick-intro">Choose the status a record gets when its action code matches. The first rule that matches wins.</p>
      ${known.length
        ? `<div class="field-hint" style="margin-bottom:6px;">Click a code to add it to the rule you are editing.</div>
           <div class="src-key-chips ms-chips">${known.map((k) =>
             `<span class="chip" data-act="insertCode" data-code="${esc(k.code)}" title="${esc(k.label)}">${esc(k.code)}</span>`).join("")}</div>`
        : ""}
      ${rules.map((rule, i) => `<div class="ms-rule">
        <div class="ms-rule-head"><span>${i === 0 ? "If" : "Else if"} action code matches</span>
          ${rules.length > 1
            ? `<button class="btn btn-sm btn-ghost" data-act="removeRule" data-index="${i}" aria-label="Remove rule ${i + 1}">Remove</button>`
            : ""}</div>
        <div class="ms-rule-row">
          <div class="form-field"><label for="ms_codes_${i}">Action codes (comma-separated)</label>
            <input id="ms_codes_${i}" data-rule-codes="${i}" value="${esc(rule.ifActionCodes.join(", "))}" autocomplete="off"></div>
          <span class="ms-arrow" aria-hidden="true">→</span>
          <div class="form-field"><label for="ms_then_${i}">Result value</label>
            <input id="ms_then_${i}" value="${esc(rule.then)}" autocomplete="off"></div>
        </div>
      </div>`).join("")}
      <button class="btn btn-sm" data-act="addRule"${rules.length >= MAX_RULES ? " disabled" : ""}>+ Add rule</button>
      <div class="ms-rule ms-else" style="margin-top:14px;">
        <div class="ms-rule-head"><span>Else</span></div>
        <div class="ms-rule-row">
          <div class="form-field"><label>Any other action code</label><input value="Everything else" disabled></div>
          <span class="ms-arrow" aria-hidden="true">→</span>
          <div class="form-field"><label for="ms_else">Result value</label>
            <input id="ms_else" value="${esc(d.statusMapping.else)}" autocomplete="off"></div>
        </div>
      </div>
      <div class="ms-summary"><b>Review</b><br>${esc(summarize(d))}</div>`;
  }

  const body = () => header() + (state.step === 1 ? codesStep() : mappingStep());

  const foot = () => `
    <span class="ms-io">
      <button class="btn btn-sm" data-act="exportJson">Export JSON</button>
      <button class="btn btn-sm" data-act="importJson">Import JSON</button>
    </span>
    <button class="btn" data-modal-close>Cancel</button>
    ${state.step === 1
      ? `<button class="btn btn-primary" data-act="next">Next →</button>`
      : `<button class="btn" data-act="back">← Back</button>
         <button class="btn btn-primary" data-act="save">Save setup</button>`}`;

  /** Validate the draft, or tell the user what is wrong and return null. */
  function clean() {
    stash();
    try {
      return normalizeSetup(draft());
    } catch (err) {
      if (!(err instanceof SetupError)) throw err;
      // Point at the step that holds the problem.
      if (/^Rule \d|^statusMapping/.test(err.message)) state.step = 2;
      else if (/^actionCodes/.test(err.message)) state.step = 1;
      repaint();
      toast(err.message, "error");
      return null;
    }
  }

  function importFile() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.onchange = async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      try {
        let parsed;
        try {
          parsed = JSON.parse(await file.text());
        } catch (err) {
          throw new SetupError("That file is not valid JSON");
        }
        const setup = normalizeSetup(parsed);
        current = withRow(setup);
        repaint();
        const from = parsed.pod && parsed.pod !== pod().name ? ` It was exported from ${parsed.pod}.` : "";
        toast(`Imported ${file.name} into ${pod().name}. Review it, then save.${from}`, "success");
      } catch (err) {
        if (!(err instanceof SetupError)) throw err;
        toast(`Could not import: ${err.message}`, "error");
      }
    };
    input.click();
  }

  openModal({
    title: `Miscellaneous setup — ${pod().name}`,
    body,
    foot,
    onPaint(bodyEl) {
      bodyEl.querySelectorAll("[data-rule-codes]").forEach((input) => {
        input.addEventListener("focus", () => { state.lastRule = Number(input.dataset.ruleCodes); });
      });
    },
    actions: {
      goStep(el) { stash(); state.step = Number(el.dataset.step); repaint(); },
      next() { stash(); state.step = 2; repaint(); },
      back() { stash(); state.step = 1; repaint(); },
      addRule() {
        stash();
        const rules = draft().statusMapping.rules;
        if (rules.length >= MAX_RULES) return;
        rules.push(blankRule());
        state.lastRule = rules.length - 1;
        repaint();
        const input = byId(`ms_codes_${rules.length - 1}`);
        if (input) input.focus();
      },
      removeRule(el) {
        stash();
        const rules = draft().statusMapping.rules;
        rules.splice(Number(el.dataset.index), 1);
        withRow(draft());
        state.lastRule = 0;
        repaint();
      },
      insertCode(el) {
        stash();
        const rules = draft().statusMapping.rules;
        const rule = rules[Math.min(state.lastRule, rules.length - 1)];
        if (!rule.ifActionCodes.includes(el.dataset.code)) rule.ifActionCodes.push(el.dataset.code);
        repaint();
      },
      exportJson() {
        const setup = clean();
        if (!setup) return;
        downloadJson(`misc-setup-${pod().name}.json`, toExport(setup, pod().name));
        toast(`Exported misc-setup-${pod().name}.json`, "success");
      },
      importJson() { importFile(); },
      async save() {
        const setup = clean();
        if (!setup) return;
        try {
          await api.saveMiscSetup(podId, setup);
          const name = pod().name;
          closeModal();
          await ctx.reload();
          toast(`Saved miscellaneous setup for ${name}`, "success");
        } catch (err) { ctx.toastError(err); }
      },
    },
  });
}
