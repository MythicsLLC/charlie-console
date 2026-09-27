// The HDL structure picker, shared by the new-workspace wizard and the
// structure editor so both behave identically.
//
// A structure is { module: { businessObject: [component, ...] } }. Every
// mutator keeps the catalog's own ordering, so the tree always reads the same
// way however the entries were picked.

import { esc } from "../util.js";

export function picked(structure, module, bo) {
  return (structure[module] && structure[module][bo]) || [];
}

export function setComponents(library, structure, module, bo, components) {
  if (!components.length) {
    if (structure[module]) {
      delete structure[module][bo];
      if (!Object.keys(structure[module]).length) delete structure[module];
    }
    return;
  }
  if (!structure[module]) structure[module] = {};
  structure[module][bo] = library[module][bo].filter((c) => components.includes(c));
}

export function toggleComponent(library, structure, module, bo, component) {
  const mine = picked(structure, module, bo);
  setComponents(library, structure, module, bo,
    mine.includes(component) ? mine.filter((c) => c !== component) : [...mine, component]);
}

export function toggleBo(library, structure, module, bo) {
  const all = library[module][bo];
  setComponents(library, structure, module, bo,
    picked(structure, module, bo).length === all.length ? [] : all.slice());
}

export function toggleModule(library, structure, module) {
  let total = 0;
  let chosen = 0;
  for (const bo of Object.keys(library[module])) {
    total += library[module][bo].length;
    chosen += picked(structure, module, bo).length;
  }
  if (chosen === total) {
    delete structure[module];
    return;
  }
  structure[module] = {};
  for (const bo of Object.keys(library[module])) structure[module][bo] = library[module][bo].slice();
}

/** Flatten a structure to {module, bo, component} rows, in catalog order. */
export function entriesOf(structure) {
  const out = [];
  for (const [module, objects] of Object.entries(structure || {})) {
    for (const [bo, names] of Object.entries(objects)) {
      for (const component of names) out.push({ module, bo, component });
    }
  }
  return out;
}

export function clone(structure) {
  return Object.fromEntries(
    Object.entries(structure).map(([module, objects]) => [
      module,
      Object.fromEntries(Object.entries(objects).map(([bo, names]) => [bo, [...names]])),
    ])
  );
}

export function componentsOf(structure) {
  const out = [];
  for (const objects of Object.values(structure)) {
    for (const names of Object.values(objects)) out.push(...names);
  }
  return out;
}

/** The checkbox tree. `highlight` marks entries that were not there before. */
export function render(library, structure, highlight) {
  const added = new Set(highlight || []);
  let html = "";

  for (const module of Object.keys(library)) {
    let total = 0;
    let chosen = 0;
    for (const bo of Object.keys(library[module])) {
      total += library[module][bo].length;
      chosen += picked(structure, module, bo).length;
    }
    const flag = chosen === 0 ? "" : chosen === total ? "checked" : "partial";

    html += `<div class="pick-group">
      <div class="pick-head">
        <input type="checkbox" class="checkbox" data-act="toggleModule" data-module="${esc(module)}"
          ${flag === "checked" ? "checked" : ""} ${flag === "partial" ? 'data-indeterminate="1"' : ""}>
        <span>${esc(module)}</span>
        <span class="count-chip">${chosen}/${total}</span>
      </div>
      <div class="pick-body">`;

    for (const bo of Object.keys(library[module])) {
      const all = library[module][bo];
      const mine = picked(structure, module, bo);
      const boFlag = mine.length === 0 ? "" : mine.length === all.length ? "checked" : "partial";
      html += `<div class="pick-bo-head">
          <input type="checkbox" class="checkbox" data-act="toggleBo"
            data-module="${esc(module)}" data-bo="${esc(bo)}"
            ${boFlag === "checked" ? "checked" : ""} ${boFlag === "partial" ? 'data-indeterminate="1"' : ""}>
          <span>${esc(bo)}</span>
        </div>
        <div class="pick-comps">
          ${all.map((component) => `<label class="pick-comp${added.has(component) ? " is-new" : ""}">
            <input type="checkbox" class="checkbox" data-act="toggleComponent"
              data-module="${esc(module)}" data-bo="${esc(bo)}" data-component="${esc(component)}"
              ${mine.includes(component) ? "checked" : ""}>
            <span>${esc(component)}</span>
          </label>`).join("")}
        </div>`;
    }
    html += `</div></div>`;
  }
  return html;
}
