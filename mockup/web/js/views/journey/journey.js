// The stepper, the step panel's chrome (title, why, status) and the Back/Next
// footer. Which step is showing lives in hdlFor(component).step; whether a step
// is done is always derived by status.js.

import { esc } from "../../util.js";
import { hdlFor } from "../../hdl.js";
import { STEPS, stepStatus, progress, firstTodoIndex, factsFor } from "./status.js";
import { renderStep } from "./steps.js";

const PILL = {
  done: ["success", "Done"],
  todo: ["accent", "To do"],
  optional: ["", "Optional"],
  skipped: ["", "Skipped"],
};

const isFinished = (state) => state === "done" || state === "skipped";

function stepperHtml(facts, current, next) {
  const items = STEPS.map((step, i) => {
    const n = i + 1;
    const { state } = stepStatus(step.id, facts);
    const prev = i ? stepStatus(STEPS[i - 1].id, facts).state : null;
    const cls = ["jr-step", `is-${state}`, n === current ? "is-current" : "", i === next ? "is-next" : ""]
      .filter(Boolean).join(" ");
    const mark = state === "done" ? "✓" : state === "skipped" ? "–" : n;
    const line = i ? `<span class="jr-line${isFinished(prev) ? " done" : ""}"></span>` : "";
    return `${line}<button class="${cls}" data-act="goStep" data-step="${n}"
        ${n === current ? 'aria-current="step"' : ""} title="${esc(step.label)}">
      <span class="jr-dot">${mark}</span><span class="jr-label">${esc(step.short)}</span>
    </button>`;
  }).join("");
  return `<div class="jr-stepper">${items}</div>`;
}

function compactHtml(step, current, done, total) {
  return `<div class="jr-compact">
    <span>Step ${current} of ${total} · <b>${esc(step.label)}</b></span>
    <span class="jr-bar" title="${done} of ${total} steps done"><i style="width:${Math.round((done / total) * 100)}%"></i></span>
  </div>`;
}

export function renderJourney(store, workspace) {
  const { module, bo, component } = store.sel;
  const state = hdlFor(component);
  const facts = factsFor(store, workspace, module, bo, component);
  const next = firstTodoIndex(facts);

  // First visit to a component: open on the first thing that needs doing.
  if (!state.stepInit) {
    state.stepInit = true;
    state.step = next === -1 ? 1 : next + 1;
  }
  state.step = Math.min(Math.max(state.step, 1), STEPS.length);

  const index = state.step - 1;
  const step = STEPS[index];
  const status = stepStatus(step.id, facts);
  const { done, total } = progress(facts);
  const [pillClass, pillLabel] = PILL[status.state];
  const isLast = index === STEPS.length - 1;

  const footer = `<div class="jr-foot">
    ${index ? `<button class="btn" data-act="prevStep">← Back</button>` : `<span></span>`}
    ${isLast
      ? `<a class="btn btn-primary" href="#/cloudUpload">Open Upload to Cloud</a>`
      : `<button class="btn${isFinished(status.state) ? " btn-primary" : ""}" data-act="nextStep">Next: ${esc(STEPS[index + 1].label)} →</button>`}
  </div>`;

  return {
    stepper: stepperHtml(facts, state.step, next) + compactHtml(step, state.step, done, total),
    body: `<div class="jr-body">
        <div class="jr-head">
          <div><h2>${esc(step.title)}</h2><p>${esc(step.why)}</p></div>
          <div class="jr-status"><span class="pill ${pillClass}">${pillLabel}</span>
            <span class="dim">${esc(status.note)}</span></div>
        </div>
        ${renderStep(step.id, store, workspace, facts)}
      </div>${footer}`,
  };
}
