// The HDL library: the module > business object > component taxonomy every
// workspace, rule, and golden template is built from. Renaming or deleting
// something here follows through to everything that names it — the server
// does the cascading. The tree renders as nested collapsible panels, one
// level per layer of the taxonomy: a module section holds its business
// object panels indented inside it, each of which holds its components as
// cards — plus each component's golden template (see hdlLibraryData.js) —
// and a component card can itself hold nested sub-component rows.

import { splitView, detailHead, facts, pick, chosen, dkPick } from "../views/dark/split.js";
import { esc, relTime, plural, pickFile, byId } from "../util.js";
import { api } from "../api.js";
import { openModal, closeModal, confirmModal, updateModal } from "../ui/modal.js";
import { toast } from "../ui/toast.js";
import {
  parseDatFile, DatParseError, mergeParsedFiles, goldenTemplateFor,
  catalogFlag, componentUsage, parentOf, childrenOf, topLevelOf,
} from "../hdlLibraryData.js";

const content = byId("content");

let filterText = "";
const collapsedModules = new Set();
const collapsedBos = new Set(); // keyed "module|bo"

// A card whose template just changed gets a brief outline, the same trick
// the Pods page uses so the change is visible after the list re-renders.
const isFresh = (iso) => Date.now() - Date.parse(iso) < 6000;

function allComponents(library) {
  const out = [];
  for (const module of Object.keys(library)) {
    for (const bo of Object.keys(library[module])) {
      for (const component of library[module][bo]) out.push({ module, bo, component });
    }
  }
  return out;
}

const isMandatory = (store, module, bo, component) =>
  catalogFlag(store.data.catalogStatus, "mandatory", module, bo, component);

// One modal for adding and editing a module, business object, or component:
// a name field, and — for a component only — whether it's mandatory (counted
// in its business object's sidebar indicator), plus which component (if any)
// it nests under. Used for create too, so a new entry can start out
// optional or already nested.
function editEntityModal({
  title, label, placeholder, initialName, saveLabel, onSave,
  mandatoryToggle, initialMandatory, parentPicker,
}) {
  let mandatory = initialMandatory !== false;
  let parent = parentPicker ? (parentPicker.current || "") : "";

  const restoreTyped = (fn) => {
    const typed = document.getElementById("cat_name").value;
    fn();
    updateModal();
    document.getElementById("cat_name").value = typed;
  };

  openModal({
    title,
    body: () => `
      <div class="form-field" style="margin-bottom:16px;">
        <label for="cat_name">${esc(label)}</label>
        <input id="cat_name" value="${esc(initialName || "")}" placeholder="${esc(placeholder || "")}">
      </div>
      ${parentPicker ? `<div class="form-field" style="margin-bottom:${mandatoryToggle ? "16px" : "0"};">
        <label for="cat_parent">Nested under</label>
        <select id="cat_parent" data-act="pickParent">
          <option value=""${parent ? "" : " selected"}>None — top-level in this business object</option>
          ${parentPicker.options.map((o) => `<option value="${esc(o)}"${o === parent ? " selected" : ""}>${esc(o)}</option>`).join("")}
        </select>
        <span class="field-hint">A component can nest under another one in the same business object — Work Terms under Work Relationship, say.</span>
      </div>` : ""}
      ${mandatoryToggle ? `<div class="form-field">
        <label>Cloud upload</label>
        <label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-weight:normal;">
          <span class="switch${mandatory ? " on" : ""}" data-act="toggleMandatory" role="switch" aria-checked="${mandatory}"><i></i></span>
          <span>${mandatory ? "Mandatory" : "Optional"}</span>
        </label>
        <span class="field-hint">${mandatory
          ? "Counted in its business object's validated indicator in the workspace sidebar. Never blocks cloud upload."
          : "Not counted in its business object's validated indicator in the workspace sidebar."}</span>
      </div>` : ""}`,
    foot: () => `<button class="btn" data-modal-close>Cancel</button>
      <button class="btn btn-primary" data-act="save">${esc(saveLabel || "Save")}</button>`,
    actions: {
      toggleMandatory: () => restoreTyped(() => { mandatory = !mandatory; }),
      pickParent: (el) => { parent = el.value; },
      save: async () => {
        const value = (document.getElementById("cat_name").value || "").trim();
        if (!value) { toast("Enter a name first"); return; }
        try {
          await onSave(value, mandatory, parentPicker ? (parent || null) : undefined);
          closeModal();
        } catch (err) { toast(err.message || "That didn't work", "error"); }
      },
    },
  });
}

// -- uploading a component's .dat template ---------------------------------
// Always for one component, from its own card. A .dat covering a whole
// business object is fine, but only this component's METADATA block is
// taken — the others in the file are left alone.
function entryPreview(entry) {
  const shown = entry.attributes.slice(0, 6);
  const rest = entry.attributes.length - shown.length;
  return `<div class="row-item" style="padding:10px 14px;">
    <div class="row-main"><div>
      <div class="row-title">${esc(entry.component)} <span class="tag mono">${plural(entry.attributes.length, "attribute")}</span></div>
      <div class="row-meta">${shown.map((a) => esc(a)).join(", ")}${rest > 0 ? `, +${rest} more` : ""}
        <span class="dim">· from ${esc(entry.fileName)}</span></div>
    </div></div>
  </div>`;
}

function openTemplateUpload(store, ctx, component) {
  let picked = null;
  let entry = null;
  let error = null;
  let skipped = [];

  async function handlePicked(file) {
    picked = file;
    entry = null;
    error = null;
    skipped = [];
    updateModal();
    let result;
    try {
      result = { fileName: file.name, entries: parseDatFile(await file.text()) };
    } catch (err) {
      result = { fileName: file.name, entries: null,
        error: err instanceof DatParseError ? err.message : "Could not read this file." };
    }
    const merged = mergeParsedFiles([result]);
    if (merged.errors.length) {
      error = merged.errors[0].message;
    } else {
      entry = merged.entries.find((e) => e.component === component) || null;
      skipped = merged.entries.filter((e) => e.component !== component).map((e) => e.component);
      if (!entry) {
        error = `${component} isn't in this file${skipped.length ? ` — it only covers ${skipped.join(", ")}` : ""}.`;
      }
    }
    updateModal();
  }

  openModal({
    title: `Upload .dat template — ${component}`,
    body: () => `
      <p class="pick-intro">Its attributes become <b>${esc(component)}</b>'s golden template. A whole
        business-object file works too.</p>
      <div class="excel-strip">
        <span class="excel-icon">📄</span>
        <div><b>.dat file</b><div class="dim">${picked
          ? `<span class="mono">${esc(picked.name)}</span>` : "No file selected"}</div></div>
        <button class="btn btn-sm" style="margin-left:auto;" data-act="choose">Choose file</button>
      </div>
      ${error ? `<div class="jr-blocked" style="margin-top:14px;">${esc(error)}</div>` : ""}
      ${entry && skipped.length
        ? `<p class="field-hint" style="margin-top:10px;">Also in this file, and left unchanged: ${esc(skipped.join(", "))}.</p>` : ""}
      ${entry
        ? `<div class="row-list" style="border:1px solid var(--border);border-radius:var(--radius-md);margin-top:14px;overflow:hidden;">
             ${entryPreview(entry)}
           </div>` : ""}`,
    foot: () => `<button class="btn" data-modal-close>Cancel</button>
      <button class="btn btn-primary"${entry ? "" : " disabled"} data-act="upload">Save template</button>`,
    actions: {
      choose: () => pickFile(".dat,.txt", handlePicked),
      upload: async () => {
        if (!entry) return;
        try {
          await api.saveHdlLibrary({ entries: [entry] });
          closeModal();
          await ctx.reload();
          toast(`Saved the golden template for ${component}`, "success");
        } catch (err) { ctx.toastError(err); }
      },
    },
  });
}

// -- shared bits both views render ------------------------------------------
function templateActions(component, t) {
  if (!t) {
    return `<button class="btn btn-sm btn-tint" data-act="addTemplate" data-component="${esc(component)}">+ Add template file</button>`;
  }
  return `<div class="row-actions">
    <button class="btn btn-sm" data-act="addTemplate" data-component="${esc(component)}">Replace</button>
    <button class="btn btn-sm" data-act="viewTemplate" data-id="${t.id}">View</button>
    <button class="btn btn-sm btn-danger" data-act="removeTemplate" data-id="${t.id}" data-component="${esc(component)}">Remove</button>
  </div>`;
}

const iconBtn = (act, ds, glyph, label) =>
  `<button class="icon-btn icon-btn-sm" data-act="${act}" ${ds} title="${esc(label)}" aria-label="${esc(label)}">${glyph}</button>`;

const optionalBadge = (mandatory) => (mandatory ? "" : `<span class="pill">Optional</span>`);

/** A compact line saying whether a component is actually referenced by any
 *  workspace or rule — the same thing the server checks before a delete,
 *  just visible up front instead of only surfacing when you try to remove it. */
function usageLine(store, module, bo, component) {
  const usage = componentUsage(store, module, bo, component);
  if (!usage.inUse) return `<div class="catalog-card-usage dim">Not used anywhere yet</div>`;
  const parts = [];
  if (usage.workspaces.length) parts.push(plural(usage.workspaces.length, "workspace"));
  if (usage.rules.length) parts.push(plural(usage.rules.length, "rule"));
  const title = [...usage.workspaces.map((w) => `Workspace: ${w}`), ...usage.rules.map((r) => `Rule: ${r}`)].join("\n");
  return `<div class="catalog-card-usage" title="${esc(title)}">Used in ${parts.join(" · ")}</div>`;
}

// The outermost layer: one collapsible panel per module, holding its
// business object panels indented inside it — the same nesting idea as
// component > sub-component, one level further out. This is also the only
// place a module with no business objects yet is reachable, since it's
// indexed by module rather than business object.
function moduleSection(store, module, boMap) {
  const key = module;
  const open = filterText ? true : !collapsedModules.has(key);
  const bos = Object.keys(boMap);
  return `<div class="panel catalog-module-section">
    <div class="catalog-module-section-head" data-drop-kind="module" data-module="${esc(module)}">
      <span class="drag-handle" draggable="true" data-drag-kind="module" data-module="${esc(module)}"
        title="Drag to reorder" aria-hidden="true">⠿</span>
      <button class="catalog-module-toggle" data-act="toggleModule" data-module="${esc(module)}" aria-expanded="${open}">
        <span class="tree-caret">${open ? "⌄" : "›"}</span>
        <span class="catalog-module-section-title">${esc(module)}</span>
        <span class="dim">${plural(bos.length, "business object")}</span>
      </button>
      <div class="row-actions">
        <button class="btn btn-sm btn-primary" data-act="addBo" data-module="${esc(module)}">+ Add BO</button>
        ${iconBtn("editModule", `data-name="${esc(module)}"`, "✎", `Edit ${module}`)}
        ${iconBtn("deleteModule", `data-name="${esc(module)}"`, "✕", `Delete ${module}`)}
      </div>
    </div>
    ${open
      ? `<div class="catalog-module-section-body">${bos.length
          ? bos.map((bo) => boCardSection(store, module, bo, boMap[bo])).join("")
          : `<div class="empty-note" style="padding:20px;">No business objects yet.</div>`}</div>`
      : ""}
  </div>`;
}

// A component nested under another renders as a compact row inside its
// parent's card, indented per level — arbitrary depth, since a sub-component
// can itself have sub-components, found the same way when its own row builds.
function catalogSubRow(store, module, bo, components, component, depth) {
  const t = goldenTemplateFor(store.data.hdlLibrary, component);
  const mandatory = isMandatory(store, module, bo, component);
  const kids = childrenOf(store, components, component);
  const ds = `data-module="${esc(module)}" data-bo="${esc(bo)}"`;
  // Three lines, like a card in miniature: name and its icons; template and
  // usage; then its actions side by side. Nesting indents it — nothing else.
  return `<div class="catalog-subrow" data-drop-kind="component" ${ds} data-name="${esc(component)}" data-depth="${depth}">
    <div class="catalog-subrow-head">
      <span class="drag-handle" draggable="true" data-drag-kind="component" ${ds} data-name="${esc(component)}"
        title="Drag to reorder, nest, or drag out to un-nest" aria-hidden="true">⠿</span>
      <span class="catalog-subrow-name">${esc(component)}</span>
      ${optionalBadge(mandatory)}
      <div class="catalog-subrow-icons">
        ${iconBtn("editComponent", `${ds} data-name="${esc(component)}"`, "✎", `Edit ${component}`)}
        ${iconBtn("deleteComponent", `${ds} data-name="${esc(component)}"`, "✕", `Delete ${component}`)}
      </div>
    </div>
    <div class="catalog-subrow-body">
      <div class="catalog-subrow-meta">
        <span class="template-dot${t ? " is-set" : ""}"></span>${t
          ? `${plural(t.attributes.length, "attribute")} <span class="dim">· ${esc(relTime(t.uploaded_at))}</span>`
          : `<span class="dim">No template yet</span>`}
      </div>
      ${usageLine(store, module, bo, component)}
      <div class="catalog-subrow-actions">
        ${t
          ? `<button class="btn btn-sm" data-act="addTemplate" data-component="${esc(component)}">Replace</button>
             <button class="btn btn-sm" data-act="viewTemplate" data-id="${t.id}">View</button>`
          : `<button class="btn btn-sm btn-tint" data-act="addTemplate" data-component="${esc(component)}">+ Add Template File</button>`}
        <button class="btn btn-sm" data-act="addSubComponent" ${ds} data-parent="${esc(component)}">+ Add Component</button>
      </div>
    </div>
    ${kids.map((c) => catalogSubRow(store, module, bo, components, c, depth + 1)).join("")}
  </div>`;
}

/** Every descendant's name, so a top-level card's search text also matches
 *  when someone searches for something nested under it. */
function descendantNames(store, components, component) {
  return childrenOf(store, components, component)
    .flatMap((c) => [c, ...descendantNames(store, components, c)]);
}

// One collapsible panel per business object; each of its TOP-LEVEL
// components renders as a card, with any nested components inside it.
function catalogCard(store, module, bo, components, component) {
  const t = goldenTemplateFor(store.data.hdlLibrary, component);
  const mandatory = isMandatory(store, module, bo, component);
  const kids = childrenOf(store, components, component);
  const search = [component, bo, module, ...descendantNames(store, components, component)].join(" ").toLowerCase();
  return `<div class="catalog-card${t ? " is-loaded" : ""}${t && isFresh(t.uploaded_at) ? " is-fresh" : ""}"
      data-drop-kind="component" data-module="${esc(module)}" data-bo="${esc(bo)}" data-name="${esc(component)}" data-search="${esc(search)}">
    <div class="catalog-card-head">
      <div class="catalog-card-title"><span class="drag-handle" draggable="true" data-drag-kind="component"
          data-module="${esc(module)}" data-bo="${esc(bo)}" data-name="${esc(component)}"
          title="Drag to reorder, or onto another component to nest it" aria-hidden="true">⠿</span> ${esc(component)} ${optionalBadge(mandatory)}</div>
      <div class="row-actions">
        ${iconBtn("editComponent", `data-module="${esc(module)}" data-bo="${esc(bo)}" data-name="${esc(component)}"`, "✎", `Edit ${component}`)}
        ${iconBtn("deleteComponent", `data-module="${esc(module)}" data-bo="${esc(bo)}" data-name="${esc(component)}"`, "✕", `Delete ${component}`)}
      </div>
    </div>
    <div class="catalog-card-template">
      <span class="template-dot${t ? " is-set" : ""}"></span>${t
        ? `${plural(t.attributes.length, "attribute")} <span class="dim">· ${esc(relTime(t.uploaded_at))}</span>`
        : `<span class="dim">No template yet</span>`}
    </div>
    ${usageLine(store, module, bo, component)}
    <div class="catalog-card-foot">${templateActions(component, t)}</div>
    <button class="btn btn-sm catalog-card-subbtn" data-act="addSubComponent" data-module="${esc(module)}" data-bo="${esc(bo)}" data-parent="${esc(component)}">+ Add Component</button>
    ${kids.length ? `<div class="catalog-subtree">${kids.map((c) => catalogSubRow(store, module, bo, components, c, 0)).join("")}</div>` : ""}
  </div>`;
}

function boCardSection(store, module, bo, components) {
  const key = `${module}|${bo}`;
  const open = filterText ? true : !collapsedBos.has(key);
  // Cards render only TOP-LEVEL components — nested ones ride along inside
  // their parent's card.
  const topLevel = topLevelOf(store, components);
  return `<div class="panel catalog-bo-panel">
    <div class="catalog-module-head" data-drop-kind="bo" data-module="${esc(module)}" data-bo="${esc(bo)}">
      <span class="drag-handle" draggable="true" data-drag-kind="bo" data-module="${esc(module)}" data-bo="${esc(bo)}"
        title="Drag to reorder within its module" aria-hidden="true">⠿</span>
      <button class="catalog-toggle" data-act="toggleBo" data-module="${esc(module)}" data-bo="${esc(bo)}" aria-expanded="${open}">
        <span class="tree-caret">${open ? "⌄" : "›"}</span>
        <span class="catalog-module-title">${esc(bo)}</span>
        <span class="dim">${plural(components.length, "component")}</span>
      </button>
      <div class="row-actions">
        <button class="btn btn-sm btn-primary" data-act="addComponent" data-module="${esc(module)}" data-bo="${esc(bo)}">+ Add Component</button>
        ${iconBtn("editBo", `data-module="${esc(module)}" data-name="${esc(bo)}"`, "✎", `Edit ${bo}`)}
        ${iconBtn("deleteBo", `data-module="${esc(module)}" data-name="${esc(bo)}"`, "✕", `Delete ${bo}`)}
      </div>
    </div>
    ${open
      ? topLevel.length
        ? `<div class="catalog-grid" data-drop-kind="bo-grid" data-module="${esc(module)}" data-bo="${esc(bo)}" style="padding:0 22px 20px;">${topLevel.map((c) => catalogCard(store, module, bo, components, c)).join("")}</div>`
        : `<div class="empty-note">No components yet.</div>`
      : ""}
  </div>`;
}

function cardView(store, library) {
  return Object.keys(library).map((module) => moduleSection(store, module, library[module])).join("");
}

// -- filtering ---------------------------------------------------------
function applyFilter() {
  const rows = [...content.querySelectorAll(".catalog-card[data-search]")];
  rows.forEach((row) => {
    row.style.display = row.dataset.search.includes(filterText) ? "" : "none";
  });
  content.querySelectorAll(".catalog-bo-panel").forEach((panel) => {
    const cardsHere = [...panel.querySelectorAll(".catalog-card")];
    const hide = cardsHere.length > 0 && !cardsHere.some((r) => r.style.display !== "none");
    panel.style.display = hide ? "none" : "";
  });
  // A module section with business objects, none of which are showing
  // (either no cards matched, or the BO itself has no components at all
  // and its name doesn't match), hides too — same logic one layer up.
  content.querySelectorAll(".catalog-module-section").forEach((section) => {
    const bosHere = [...section.querySelectorAll(".catalog-bo-panel")];
    const hide = bosHere.length > 0 && !bosHere.some((p) => p.style.display !== "none");
    section.style.display = hide ? "none" : "";
  });
}

// -- drag to rearrange ---------------------------------------------------
// Native HTML5 drag-and-drop. A small handle starts the drag; the row it
// belongs to (module section, business object panel, or component card/row)
// is what actually moves. Hovering another row of the SAME kind shows where
// it'll land — near the top or bottom edge reorders before/after that row,
// the middle (components only) nests it under that row instead. Dropping a
// component on its business object's own empty grid area (not on a card)
// un-nests it back to top-level. Nothing ever moves to a different business
// object or module — only reordering and nesting within the same one.
let dragItem = null; // { kind: "module"|"bo"|"component", module, bo, name }

function clearDropMarks() {
  content.querySelectorAll(".drop-before,.drop-after,.drop-nest,.drop-nest-out").forEach((el) =>
    el.classList.remove("drop-before", "drop-after", "drop-nest", "drop-nest-out"));
}

/** Where `list` (the exact array/key order the server reorders) says to
 *  insert something now sitting right after `name` — null means the end. */
function afterName(list, name) {
  const i = list.indexOf(name);
  return i >= 0 && i + 1 < list.length ? list[i + 1] : null;
}

/** Top/bottom-edge vs. middle of `target`'s own box, from the pointer's Y
 *  position — components allow a middle "nest" zone, modules and business
 *  objects only ever reorder (before/after), since they can't nest. */
function dragZone(target, event, allowNest) {
  const rect = target.getBoundingClientRect();
  const y = event.clientY - rect.top;
  if (allowNest && y > rect.height * 0.25 && y < rect.height * 0.75) return "nest";
  return y < rect.height / 2 ? "before" : "after";
}

/** Whether dropping `item` on `target` is a move this page supports at all —
 *  same kind, same module (and same business object, for components), and
 *  not onto itself. Shared by the hover indicator and the actual drop so
 *  they never disagree about what's allowed. */
function isValidDropTarget(item, target) {
  if (!item) return false;
  const kind = target.dataset.dropKind;
  if (kind === "bo-grid") {
    return item.kind === "component" && target.dataset.module === item.module && target.dataset.bo === item.bo;
  }
  if (kind !== item.kind) return false;
  if (kind === "module") return target.dataset.module !== item.module;
  if (kind === "bo") return target.dataset.module === item.module && target.dataset.bo !== item.bo;
  return target.dataset.module === item.module && target.dataset.bo === item.bo && target.dataset.name !== item.name;
}

async function commitDrop(item, target, event, store, ctx) {
  const kind = target.dataset.dropKind;
  try {
    if (kind === "bo-grid") {
      // Dropped on the business object's own background, not on any card:
      // clear the parent, promoting the component back to top-level.
      await api.editComponent(item.module, item.bo, item.name, item.name, undefined, null);
    } else if (kind === "module") {
      const list = Object.keys(store.data.catalogLibrary);
      const zone = dragZone(target, event, false);
      const before = zone === "after" ? afterName(list, target.dataset.module) : target.dataset.module;
      await api.reorderModules(item.module, before);
    } else if (kind === "bo") {
      const list = Object.keys(store.data.catalogLibrary[item.module] || {});
      const zone = dragZone(target, event, false);
      const before = zone === "after" ? afterName(list, target.dataset.bo) : target.dataset.bo;
      await api.reorderBos(item.module, item.bo, before);
    } else if (kind === "component") {
      const zone = dragZone(target, event, true);
      if (zone === "nest") {
        await api.editComponent(item.module, item.bo, item.name, item.name, undefined, target.dataset.name);
      } else {
        const list = (store.data.catalogLibrary[item.module] || {})[item.bo] || [];
        const before = zone === "after" ? afterName(list, target.dataset.name) : target.dataset.name;
        await api.reorderComponents(item.module, item.bo, item.name, before);
      }
    } else {
      return;
    }
    await ctx.reload();
  } catch (err) {
    ctx.toastError(err);
  }
}

function wireDragAndDrop(store, ctx) {
  content.ondragstart = (e) => {
    const handle = e.target.closest(".drag-handle");
    if (!handle) return;
    dragItem = {
      kind: handle.dataset.dragKind,
      module: handle.dataset.module || null,
      bo: handle.dataset.bo || null,
      name: handle.dataset.name || null,
    };
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", dragItem.name || dragItem.bo || dragItem.module || "");
    handle.closest("[data-drop-kind]")?.classList.add("is-dragging");
  };

  content.ondragover = (e) => {
    clearDropMarks();
    const target = e.target.closest("[data-drop-kind]");
    if (!target || !isValidDropTarget(dragItem, target)) return;
    e.preventDefault();
    const kind = target.dataset.dropKind;
    if (kind === "bo-grid") { target.classList.add("drop-nest-out"); return; }
    const zone = dragZone(target, e, kind === "component");
    target.classList.add(zone === "nest" ? "drop-nest" : zone === "after" ? "drop-after" : "drop-before");
  };

  content.ondrop = async (e) => {
    const target = e.target.closest("[data-drop-kind]");
    const item = dragItem;
    clearDropMarks();
    dragItem = null;
    if (!target || !isValidDropTarget(item, target)) return;
    e.preventDefault();
    await commitDrop(item, target, e, store, ctx);
  };

  content.ondragend = () => {
    clearDropMarks();
    content.querySelectorAll(".is-dragging").forEach((el) => el.classList.remove("is-dragging"));
    dragItem = null;
  };
}

// ------------------------------------------------------ dark: list + detail
// Modules and their business objects on the left; the chosen business
// object's component cards (the same section the light layout stacks) on
// the right, with drag-to-reorder still working inside it.
function renderDark(store) {
  const library = store.data.catalogLibrary || {};
  const modules = Object.keys(library);
  const keys = modules.flatMap((m) => Object.keys(library[m]).map((bo) => ({ id: `${m}|${bo}`, module: m, bo })));
  const current = pick(keys, chosen("hdlLibrary"));
  // The detail pane has no collapse toggle, so its business object is always open.
  if (current) collapsedBos.delete(current.id);
  const groups = modules.map((m) => ({
    label: `<span>${esc(m)}</span><span class="dk-group-tools">
      <button class="dk-mini" data-act="addBo" data-module="${esc(m)}" title="Add a business object to ${esc(m)}" aria-label="Add a business object to ${esc(m)}">＋</button>
      <button class="dk-mini" data-act="editModule" data-name="${esc(m)}" title="Rename ${esc(m)}" aria-label="Rename ${esc(m)}">✎</button>
      <button class="dk-mini" data-act="deleteModule" data-name="${esc(m)}" title="Delete ${esc(m)}" aria-label="Delete ${esc(m)}">✕</button></span>`,
    items: Object.keys(library[m]).map((bo) => ({
      act: "dkPick", data: { page: "hdlLibrary", id: `${m}|${bo}` }, active: current && current.id === `${m}|${bo}`,
      title: esc(bo), meta: String(library[m][bo].length),
    })),
  }));
  // A module with no business objects still needs its heading (and its + button).
  const emptyModules = modules.filter((m) => !Object.keys(library[m]).length).map((m) => `<div class="dk-group-label">
    ${groups.find((g) => g.label.includes(`>${esc(m)}<`)).label}</div><div class="dk-empty dk-empty-sm">No business objects yet.</div>`).join("");
  const count = allComponents(library).length;
  return splitView({
    title: "HDL Library",
    intro: `${plural(count, "component")} across ${plural(modules.length, "module")}.`,
    tools: `<button class="btn btn-sm btn-primary" data-act="addModule">Add module</button>`,
    groups,
    empty: emptyModules || "The library is empty. Add a module to get started.",
    detail: current
      ? `${detailHead({ kicker: esc(current.module), title: esc(current.bo),
          sub: "Components, their golden templates, and how they nest. Drag a card to reorder or nest it." })}
         ${boCardSection(store, current.module, current.bo, library[current.module][current.bo])}`
      : `<div class="dk-empty">Pick a business object.</div>`,
  }).replace('<div class="dk-list-body">', `<div class="dk-list-body">${keys.length ? emptyModules : ""}`);
}

function mountDark(el, store, ctx) {
  wireDragAndDrop(store, ctx);
}

export default {
  id: "hdlLibrary",
  icon: "▤",
  group: "Libraries",
  roles: ["admin"],
  label: () => "HDL Library",
  crumb: () => ["HDL Library"],
  renderDark,
  mountDark,

  render(store) {
    const library = store.data.catalogLibrary || {};
    const modules = Object.keys(library);
    const items = allComponents(library);
    return `
      <div class="page-header">
        <div><h1>HDL Library</h1>
          <p>Modules, business objects and components, with their golden templates.</p></div>
        <div class="page-actions">
          <button class="btn btn-primary" data-act="addModule">+ Add module</button>
        </div>
      </div>
      ${modules.length ? `
      <div class="cloud-toolbar">
        <input id="catalogSearch" placeholder="Filter by component, business object, module…">
        <span class="count">${plural(items.length, "component")}</span>
      </div>` : ""}
      ${modules.length
        ? cardView(store, library)
        : `<div class="empty-note">The library is empty. Add a module to get started.</div>`}`;
  },

  mount(el, store, ctx) {
    wireDragAndDrop(store, ctx);
    const input = content.querySelector("#catalogSearch");
    if (!input) return;
    input.value = filterText;
    applyFilter();
    input.oninput = () => {
      const wasFiltering = !!filterText;
      filterText = input.value.trim().toLowerCase();
      const isFiltering = !!filterText;
      // A collapsed business object has no cards in the DOM at all, so
      // starting or clearing a search has to re-render (a search in progress
      // forces every panel open — see boCardSection). Once that's settled,
      // further keystrokes just toggle display, so typing keeps its focus.
      if (wasFiltering !== isFiltering) {
        ctx.rerender();
        const fresh = content.querySelector("#catalogSearch");
        if (fresh) { fresh.focus(); fresh.setSelectionRange(fresh.value.length, fresh.value.length); }
      } else {
        applyFilter();
      }
    };
  },

  actions: {
    dkPick,
    toggleModule(el, store, ctx) {
      const key = el.dataset.module;
      if (collapsedModules.has(key)) collapsedModules.delete(key);
      else collapsedModules.add(key);
      ctx.rerender();
    },

    toggleBo(el, store, ctx) {
      const key = `${el.dataset.module}|${el.dataset.bo}`;
      if (collapsedBos.has(key)) collapsedBos.delete(key);
      else collapsedBos.add(key);
      ctx.rerender();
    },

    addTemplate: (el, store, ctx) => openTemplateUpload(store, ctx, el.dataset.component),

    viewTemplate(el, store) {
      const t = (store.data.hdlLibrary || []).find((x) => x.id === Number(el.dataset.id));
      if (!t) return;
      openModal({
        title: `${t.component} — golden template`,
        body: () => `<p class="pick-intro dim">${t.module ? `${esc(t.module)} › ${esc(t.bo)} · ` : ""}from ${esc(t.fileName)}</p>
          <div class="code-block">METADATA|${esc(t.component)}|${esc(t.attributes.join("|"))}</div>`,
        foot: () => `<button class="btn btn-primary" data-modal-close>Close</button>`,
      });
    },

    removeTemplate(el, store, ctx) {
      const id = Number(el.dataset.id);
      const component = el.dataset.component;
      confirmModal({
        title: "Remove golden template",
        message: `Remove the golden template for <b>${esc(component)}</b>? The component itself stays in the library.`,
        confirmLabel: "Remove",
        danger: true,
        onConfirm: async () => {
          try {
            await api.deleteHdlTemplate(id);
            await ctx.reload();
            toast("Golden template removed");
          } catch (err) { ctx.toastError(err); }
        },
      });
    },

    addModule(el, store, ctx) {
      editEntityModal({
        title: "Add module", label: "Module name", placeholder: "Compensation", saveLabel: "Add module",
        onSave: async (name) => {
          await api.createModule(name);
          await ctx.reload();
          toast(`Added ${name}`, "success");
        },
      });
    },
    editModule(el, store, ctx) {
      const name = el.dataset.name;
      editEntityModal({
        title: `Edit ${name}`, label: "Module name", initialName: name, saveLabel: "Save",
        onSave: async (newName) => {
          await api.editModule(name, newName);
          await ctx.reload();
          toast(newName === name ? "Saved" : `Renamed to ${newName}`, "success");
        },
      });
    },
    deleteModule(el, store, ctx) {
      const name = el.dataset.name;
      confirmModal({
        title: "Delete module", message: `Delete <b>${esc(name)}</b>? It must have no business objects left.`,
        confirmLabel: "Delete", danger: true,
        onConfirm: async () => {
          try { await api.deleteModule(name); await ctx.reload(); toast("Module deleted"); }
          catch (err) { ctx.toastError(err); }
        },
      });
    },

    addBo(el, store, ctx) {
      const module = el.dataset.module;
      editEntityModal({
        title: `Add business object — ${module}`, label: "Business object name", placeholder: "Benefits Enrollment",
        saveLabel: "Add",
        onSave: async (name) => {
          await api.createBo(module, name);
          await ctx.reload();
          toast(`Added ${name}`, "success");
        },
      });
    },
    editBo(el, store, ctx) {
      const { module, name } = el.dataset;
      editEntityModal({
        title: `Edit ${name}`, label: "Business object name", initialName: name, saveLabel: "Save",
        onSave: async (newName) => {
          await api.editBo(module, name, newName);
          await ctx.reload();
          toast(newName === name ? "Saved" : `Renamed to ${newName}`, "success");
        },
      });
    },
    deleteBo(el, store, ctx) {
      const { module, name } = el.dataset;
      confirmModal({
        title: "Delete business object", message: `Delete <b>${esc(name)}</b>? It must have no components left.`,
        confirmLabel: "Delete", danger: true,
        onConfirm: async () => {
          try { await api.deleteBo(module, name); await ctx.reload(); toast("Business object deleted"); }
          catch (err) { ctx.toastError(err); }
        },
      });
    },

    addComponent(el, store, ctx) {
      const { module, bo } = el.dataset;
      const components = (store.data.catalogLibrary[module] || {})[bo] || [];
      editEntityModal({
        title: `Add component — ${bo}`, label: "Component name", placeholder: "BenefitElection", saveLabel: "Add",
        mandatoryToggle: true,
        parentPicker: { options: components, current: null },
        onSave: async (name, mandatory, parent) => {
          await api.createComponent(module, bo, name, mandatory, parent || undefined);
          await ctx.reload();
          toast(`Added ${name}`, "success");
        },
      });
    },
    addSubComponent(el, store, ctx) {
      const { module, bo, parent } = el.dataset;
      editEntityModal({
        title: `Add sub-component — ${parent}`, label: "Component name", placeholder: "WorkTerms", saveLabel: "Add",
        mandatoryToggle: true,
        onSave: async (name, mandatory) => {
          await api.createComponent(module, bo, name, mandatory, parent);
          await ctx.reload();
          toast(`Added ${name} under ${parent}`, "success");
        },
      });
    },
    editComponent(el, store, ctx) {
      const { module, bo, name } = el.dataset;
      const components = (store.data.catalogLibrary[module] || {})[bo] || [];
      // A component can't nest under itself or under its own descendant —
      // that would be a cycle — so both are left out of the picker.
      const descendants = new Set(descendantNames(store, components, name));
      const options = components.filter((c) => c !== name && !descendants.has(c));
      editEntityModal({
        title: `Edit ${name}`, label: "Component name", initialName: name, saveLabel: "Save",
        mandatoryToggle: true, initialMandatory: isMandatory(store, module, bo, name),
        parentPicker: { options, current: parentOf(store, name) },
        onSave: async (newName, mandatory, parent) => {
          await api.editComponent(module, bo, name, newName, mandatory, parent);
          await ctx.reload();
          toast(newName === name ? "Saved" : `Renamed to ${newName}`, "success");
        },
      });
    },
    deleteComponent(el, store, ctx) {
      const { module, bo, name } = el.dataset;
      confirmModal({
        title: "Delete component",
        message: `Delete <b>${esc(name)}</b>? This is refused if any workspace or rule still uses it, or if it still has sub-components.`,
        confirmLabel: "Delete", danger: true,
        onConfirm: async () => {
          try { await api.deleteComponent(module, bo, name); await ctx.reload(); toast("Component deleted"); }
          catch (err) { ctx.toastError(err); }
        },
      });
    },
  },
};
