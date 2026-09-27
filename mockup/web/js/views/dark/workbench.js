// The dark theme's workspace layout. The HDL structure is a Finder-style
// column browser across the top (module › business object › component), the
// current step fills the stage, and an inspector on the right holds the
// component's progress, all eleven steps as a checklist, and its actions.
// Same selection and the same actions as the light tree (workspaceDetail.js);
// only the arrangement differs.

import { esc } from "../../util.js";
import { openModal, isModalOpen } from "../../ui/modal.js";
import { hdlFor, boKey, isBoQueued } from "../../hdl.js";
import { podChip } from "../../ui/chips.js";
import { boQueueReadiness, topLevelOf, childrenOf, catalogFlag } from "../../hdlLibraryData.js";
import { renderJourney } from "../journey/journey.js";
import { STEPS, progress, factsFor, stepStatus } from "../journey/status.js";
import { collapsedComponentNodes } from "../workspaceDetail.js";
import { renderBoScreen, isBoView } from "../boScreen.js";

function column(label, cells, empty) {
  return `<div class="wb-col" role="group" aria-label="${esc(label)}">
    <div class="wb-col-label">${esc(label)}</div>
    <div class="wb-col-body">${cells || `<div class="wb-col-empty">${esc(empty)}</div>`}</div>
  </div>`;
}

function componentCells(store, workspace, module, bo, components, component, depth) {
  const active = !isBoView() && component === store.sel.component;
  const { done, total } = progress(factsFor(store, workspace, module, bo, component));
  const kids = childrenOf(store, components, component);
  const mandatory = catalogFlag(store.data.catalogStatus, "mandatory", module, bo, component);
  const key = `${workspace.id}|${component}`;
  const open = !collapsedComponentNodes.has(key);
  const validated = hdlFor(component).validated;
  let html = `<div class="wb-cell${active ? " is-active" : ""}" style="--depth:${depth}" data-act="pickComponent"
      data-module="${esc(module)}" data-bo="${esc(bo)}" data-component="${esc(component)}" role="button" tabindex="0">
    ${kids.length
      ? `<span class="wb-twisty" data-act="toggleComponentNode" data-key="${esc(key)}" role="button"
           aria-expanded="${open}" title="${open ? "Hide" : "Show"} sub-components">${open ? "⌄" : "›"}</span>`
      : `<span class="wb-twisty"></span>`}
    <span class="wb-cell-label">${esc(component)}</span>
    ${mandatory ? `<span class="wb-req${validated ? " is-done" : ""}"
      title="Mandatory${validated ? " — validated" : " — not validated yet"}">●</span>` : ""}
    <span class="jr-ring" style="--p:${Math.round((done / total) * 100)}" title="${done} of ${total} steps done"></span>
  </div>`;
  if (kids.length && open) {
    html += kids.map((c) => componentCells(store, workspace, module, bo, components, c, depth + 1)).join("");
  }
  return html;
}

function browser(store, workspace) {
  const { module, bo } = store.sel;
  const modules = Object.keys(workspace.structure);
  const bos = module ? Object.keys(workspace.structure[module]) : [];
  const components = module && bo ? workspace.structure[module][bo] : [];

  const moduleCells = modules.map((m) => `<div class="wb-cell${m === module ? " is-active" : ""}" data-act="pickModule"
      data-module="${esc(m)}" role="button" tabindex="0">
    <span class="wb-cell-label">${esc(m)}</span>
    <span class="wb-cell-meta">${Object.keys(workspace.structure[m]).length}</span><span class="wb-chev">›</span>
  </div>`).join("");

  const boCells = bos.map((b) => {
    const queued = isBoQueued(boKey(workspace.id, module, b));
    const readiness = boQueueReadiness(store, module, b, workspace.structure[module][b]);
    return `<div class="wb-cell${b === bo ? " is-active" : ""}${b === bo && isBoView() ? " is-open" : ""}" data-act="pickBo"
        data-module="${esc(module)}" data-bo="${esc(b)}" role="button" tabindex="0"
        title="Open ${esc(b)}: .dat files and cloud upload">
      <span class="wb-cell-label">${esc(b)}</span>
      ${queued ? `<span class="tree-cloud-badge" title="Queued for cloud upload">☁</span>` : ""}
      <span class="wb-cell-meta${readiness.ready ? " is-ready" : ""}"
        title="${readiness.validated} of ${readiness.total} mandatory components validated">${readiness.validated}/${readiness.total}</span>
      <span class="wb-chev">›</span>
    </div>`;
  }).join("");

  const compCells = topLevelOf(store, components)
    .map((c) => componentCells(store, workspace, module, bo, components, c, 0)).join("");

  return `<nav class="wb-browser" aria-label="HDL structure">
    ${column("Module", moduleCells, "No modules in this workspace.")}
    ${column("Business object", boCells, "Pick a module.")}
    ${column("Component", compCells, "Pick a business object.")}
  </nav>`;
}

const MARK = { done: "✓", skipped: "–" };

// The nine steps fall into four phases; the inspector groups them so the
// journey reads as prepare → shape → check → deliver rather than a flat list.
const PHASES = [
  { label: "Prepare", steps: ["bulkExcel", "attributes", "keys"] },
  { label: "Shape", steps: ["excel", "oracle", "reportMap"] },
  { label: "Check", steps: ["rules", "validate"] },
  { label: "Deliver", steps: ["review"] },
];
const phaseOf = (id) => PHASES.find((p) => p.steps.includes(id)).label;
const isFinished = (state) => state === "done" || state === "skipped";

/** Every component in the selected business object, in tree order (parents
 *  before their sub-components) — the order J/K and the arrows walk. */
export function siblings(store, workspace) {
  const { module, bo } = store.sel;
  const components = workspace.structure[module]?.[bo] || [];
  const out = [];
  const walk = (c) => { out.push(c); childrenOf(store, components, c).forEach(walk); };
  topLevelOf(store, components).forEach(walk);
  return out;
}

const isComplete = (store, workspace, component) => {
  const { module, bo } = store.sel;
  const { done, total } = progress(factsFor(store, workspace, module, bo, component));
  return done === total;
};

/** The next component in this business object that still has work to do. */
export function nextOpen(store, workspace) {
  const list = siblings(store, workspace);
  const at = list.indexOf(store.sel.component);
  const rest = [...list.slice(at + 1), ...list.slice(0, at)];
  return rest.find((c) => !isComplete(store, workspace, c)) || null;
}

function ring(done, total) {
  const r = 26;
  const c = 2 * Math.PI * r;
  const filled = total ? (done / total) * c : 0;
  return `<svg class="wb-ring" viewBox="0 0 64 64" aria-hidden="true">
    <circle cx="32" cy="32" r="${r}" class="wb-ring-track"/>
    <circle cx="32" cy="32" r="${r}" class="wb-ring-fill" stroke-dasharray="${filled.toFixed(1)} ${c.toFixed(1)}"/>
  </svg>`;
}

function inspector(store, workspace) {
  const { module, bo, component } = store.sel;
  const facts = factsFor(store, workspace, module, bo, component);
  const { done, total } = progress(facts);
  const current = hdlFor(component).step;
  const mandatory = catalogFlag(store.data.catalogStatus, "mandatory", module, bo, component);
  const list = siblings(store, workspace);
  const at = list.indexOf(component);
  const upNext = STEPS.find((s) => !isFinished(stepStatus(s.id, facts).state));
  const complete = done === total;
  const next = complete ? nextOpen(store, workspace) : null;

  const phases = PHASES.map((phase) => {
    const steps = phase.steps.map((id) => {
      const i = STEPS.findIndex((s) => s.id === id);
      const step = STEPS[i];
      const n = i + 1;
      const { state, note } = stepStatus(id, facts);
      return `<li><button class="wb-step is-${state}${n === current ? " is-current" : ""}" data-act="goStep" data-step="${n}"
          ${n === current ? 'aria-current="step"' : ""}>
        <span class="wb-step-mark" aria-hidden="true">${MARK[state] || n}</span>
        <span class="wb-step-text"><span class="wb-step-label">${esc(step.label)}</span>
          <span class="wb-step-note">${esc(note)}</span></span>
      </button></li>`;
    }).join("");
    const finished = phase.steps.filter((id) => isFinished(stepStatus(id, facts).state)).length;
    return `<div class="wb-phase${finished === phase.steps.length ? " is-done" : ""}">
      <div class="wb-phase-label"><span>${phase.label}</span><span>${finished}/${phase.steps.length}</span></div>
      <ol class="wb-steps">${steps}</ol>
    </div>`;
  }).join("");

  return `<aside class="wb-inspector" aria-label="${esc(component)} progress">
    <div class="wb-insp-head">
      <div class="wb-insp-top">
        <span class="dk-kicker">${esc(module)} › ${esc(bo)}</span>
        <span class="wb-sib" role="group" aria-label="Components in ${esc(bo)}">
          <button class="wb-sib-btn" data-act="wbSibling" data-dir="-1"${at > 0 ? "" : " disabled"}
            title="Previous component (K)" aria-label="Previous component">‹</button>
          <span class="wb-sib-pos">${at + 1} of ${list.length}</span>
          <button class="wb-sib-btn" data-act="wbSibling" data-dir="1"${at < list.length - 1 ? "" : " disabled"}
            title="Next component (J)" aria-label="Next component">›</button>
        </span>
      </div>
      <h2>${esc(component)}</h2>
      <div class="wb-insp-tags">
        ${mandatory ? `<span class="pill warning">Mandatory</span>` : `<span class="pill">Optional</span>`}
        ${hdlFor(component).validated ? `<span class="pill success"><span class="pill-dot"></span>Validated</span>` : ""}
      </div>
    </div>
    <div class="wb-progress">
      <div class="wb-ring-wrap">${ring(done, total)}<span class="wb-ring-num">${Math.round((done / total) * 100)}<small>%</small></span></div>
      <div class="wb-progress-text">
        <b>${done} of ${total} steps done</b>
        <span>${complete ? "Everything's done for this component." : `Up next: ${esc(upNext.label)}`}</span>
      </div>
    </div>
    <div class="wb-phases">${phases}</div>
    ${next ? `<div class="wb-insp-actions">
      <button class="btn btn-primary" data-act="wbGoTo" data-component="${esc(next)}">Next component: ${esc(next)} ›</button>
    </div>` : ""}
  </aside>`;
}

// ------------------------------------------------ the browser's dock state
// Once a component is picked the browser folds into a one-line path; hovering
// the path drops the full browser down over the page, the way the top bar's
// group panels do. Picking a module or business object inside the drop-down
// keeps it open (the page re-renders under the pointer, so hover alone can't);
// picking a component folds it again. "Pin" keeps it open for good.
const PIN_KEY = "charlie-wb-pinned";
let pinned = false;
try {
  pinned = localStorage.getItem(PIN_KEY) === "1";
} catch (err) {
  /* ignore */
}
let docked = false;     // folded into the path strip
let holdOpen = false;   // drop-down stays open across the next re-render
let lastWorkspace = null;
let lastStageKey = null; // workspace|component|step last shown on the stage

/** A component was chosen (browser cell or ⌘K) in workspace `wsId`: fold
 *  the browser away — including when ⌘K jumps into another workspace. */
export function dockBrowser(wsId) {
  lastWorkspace = wsId;
  docked = true;
  holdOpen = false;
}

export function togglePin() {
  pinned = !pinned;
  try {
    localStorage.setItem(PIN_KEY, pinned ? "1" : "0");
  } catch (err) {
    /* ignore */
  }
}

/** After each render: keep the drop-down open while someone is choosing in it. */
export function mountWorkbench(content) {
  const dock = content.querySelector(".wb-dock");
  if (!dock) return;
  dock.addEventListener("mousedown", (event) => {
    if (event.target.closest(".wb-flyout")) holdOpen = true;
  });
  dock.addEventListener("mouseleave", () => {
    holdOpen = false;
    dock.classList.remove("is-open");
  });
}

function pathStrip(store) {
  const { module, bo, component } = store.sel;
  const crumbs = [module, bo, component].filter(Boolean).map(esc).join(`<span class="wb-sep">›</span>`);
  return `<button class="wb-path" aria-haspopup="true" aria-label="HDL structure: ${esc([module, bo, component].join(" › "))}. Show the structure browser">
    <span class="wb-path-crumbs">${crumbs}</span>
    <span class="wb-path-hint" aria-hidden="true">Browse ⌄</span>
  </button>`;
}

export function renderWorkbench(store) {
  const workspace = store.activeWorkspace();
  const pod = store.podOf(workspace);
  const { bo, component } = store.sel;
  // A different workspace opens with its browser showing.
  if (workspace.id !== lastWorkspace) {
    lastWorkspace = workspace.id;
    docked = false;
    holdOpen = false;
  }
  // The business-object screen keeps the browser open: you came here to choose.
  const folded = docked && !pinned && !!component && !isBoView();
  const journey = component ? renderJourney(store, workspace) : null;

  // The stage gets a "Step n of 10 · Phase" line over its title, and fades in
  // only when the step or component actually changes — not on every re-render.
  let stageClass = "";
  if (journey) {
    const n = hdlFor(component).step;
    const key = `${workspace.id}|${component}|${n}`;
    if (key !== lastStageKey) stageClass = " is-entering";
    lastStageKey = key;
    journey.body = journey.body.replace("<h2>",
      `<div class="wb-stage-kicker">Step ${n} of ${STEPS.length} · ${phaseOf(STEPS[n - 1].id)}</div><h2>`);
  }

  const all = [...store.componentsIn(workspace)];
  const validated = all.filter((c) => hdlFor(c).validated).length;
  return `<div class="wb">
    <header class="wb-head">
      <div class="wb-title">
        <a class="wb-back" href="#/workspaces">‹ Workspaces</a>
        <h1>${esc(workspace.name)}</h1>
        <div class="wb-sub">
          ${podChip(pod)}${pod ? `<span>${esc(pod.customer)} · ${esc(pod.env)}</span>` : ""}
          <span class="wb-ws-meter" title="${validated} of ${all.length} components validated">
            <span class="dk-bar"><i style="width:${all.length ? Math.round((validated / all.length) * 100) : 0}%"></i></span>
            ${validated} of ${all.length} components validated</span>
        </div>
      </div>
      <div class="wb-head-actions">
        ${bo ? `<button class="btn btn-sm" data-act="bulkUploadHere">Upload Customer Data</button>` : ""}
        ${store.isAdmin ? `<button class="btn btn-sm" data-act="editStructure">Edit structure</button>` : ""}
        <button class="btn btn-sm${pinned ? " is-on" : ""}" data-act="wbPin" aria-pressed="${pinned}"
          title="${pinned ? "Let the browser fold away after you pick a component" : "Keep the structure browser open"}">${
          pinned ? "Unpin browser" : "Pin browser"}</button>
        <button class="icon-btn wb-keys-btn" data-act="wbShortcuts" title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts">⌨</button>
      </div>
    </header>
    ${folded
      ? `<div class="wb-dock${holdOpen ? " is-open" : ""}">
          ${pathStrip(store)}
          <div class="wb-flyout">${browser(store, workspace)}</div>
        </div>`
      : browser(store, workspace)}
    ${isBoView() && bo
      ? `<div class="wb-main is-bo"><div class="wb-bo">${renderBoScreen(store, workspace)}</div></div>`
      : journey
      ? `<div class="wb-main">
          <section class="panel jr-panel wb-stage${stageClass}">${journey.body}</section>
          ${inspector(store, workspace)}
        </div>`
      : `<div class="wb-main is-empty"><div class="dk-empty">This workspace has no components yet.${
          store.isAdmin ? ` Use <b>Edit structure</b> to add some.` : ""}</div></div>`}
  </div>`;
}

// ------------------------------------------------------ keyboard shortcuts
const SHORTCUTS = [
  ["]", "Next step"], ["[", "Previous step"],
  ["J", "Next component"], ["K", "Previous component"],
  ["B", "Open the structure browser"],
  ["Ctrl K", "Search everything"], ["?", "Show these shortcuts"],
];

export function showShortcuts() {
  openModal({
    title: "Keyboard shortcuts",
    body: () => `<dl class="wb-keys">${SHORTCUTS.map(([key, what]) =>
      `<div><dt><kbd>${esc(key)}</kbd></dt><dd>${esc(what)}</dd></div>`).join("")}</dl>`,
    foot: () => `<button class="btn btn-primary" data-modal-close>Done</button>`,
  });
}

// One listener for the life of the page; it only acts while the dark
// workbench is on screen and nobody is typing, in a dialog, or searching.
document.addEventListener("keydown", (event) => {
  if (!document.querySelector(".dk-page .wb")) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest && event.target.closest("input, select, textarea, [contenteditable]")) return;
  if (isModalOpen() || document.querySelector(".palette-overlay")) return;
  const press = (selector) => {
    const el = document.querySelector(selector);
    if (el && !el.disabled) el.click();
  };
  const dock = document.querySelector(".wb-dock");
  switch (event.key) {
    case "]": press('.wb-stage [data-act="nextStep"]'); break;
    case "[": press('.wb-stage [data-act="prevStep"]'); break;
    case "j": case "J": press('[data-act="wbSibling"][data-dir="1"]'); break;
    case "k": case "K": press('[data-act="wbSibling"][data-dir="-1"]'); break;
    case "b": case "B":
      if (!dock) return;
      holdOpen = !dock.classList.contains("is-open");
      dock.classList.toggle("is-open", holdOpen);
      break;
    case "Escape":
      if (!dock || !dock.classList.contains("is-open")) return;
      holdOpen = false;
      dock.classList.remove("is-open");
      break;
    case "?": showShortcuts(); break;
    default: return;
  }
  event.preventDefault();
});
