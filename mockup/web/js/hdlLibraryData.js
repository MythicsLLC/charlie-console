// Parsing an uploaded .dat file into golden HDL templates. This mirrors the
// exact format hdl.js already generates (see buildComponentDat/buildBoDat):
// a METADATA line naming the component and its attributes, MERGE rows of
// sample data under it, and a blank line between components when a whole
// business object was exported together. Pure: no DOM, so it's unit tested.

import { boValidationProgress } from "./hdl.js";

export class DatParseError extends Error {}

/** One { component, attributes, recordCount } per METADATA block found, in
 *  the order they appear. Throws DatParseError if the file has none at all —
 *  that means it isn't an HDL .dat file, not that it's merely empty. */
export function parseDatFile(text) {
  const blocks = String(text || "").split(/\r?\n\s*\r?\n/);
  const entries = [];
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const metaLine = lines.find((l) => l.startsWith("METADATA|"));
    if (!metaLine) continue;

    const [, component, ...rawAttrs] = metaLine.split("|");
    if (!component || !component.trim()) continue;
    const attributes = [];
    for (const raw of rawAttrs) {
      const name = raw.trim();
      if (name && !attributes.includes(name)) attributes.push(name);
    }
    if (!attributes.length) continue;

    entries.push({
      component: component.trim(),
      attributes,
      recordCount: lines.filter((l) => l.startsWith("MERGE|")).length,
    });
  }
  if (!entries.length) {
    throw new DatParseError("No METADATA line found — this doesn't look like an HDL .dat file.");
  }
  return entries;
}

/** Combine the parse results of several files into one list to preview and
 *  save. `results` is one { fileName, entries } (from parseDatFile) or
 *  { fileName, error } per file — a file that failed to parse contributes no
 *  entries but is still reported, so the good files in the batch aren't held
 *  up by one bad one. Every entry is tagged with the file it came from. If
 *  two files name the same component, the file chosen later wins — the same
 *  "uploading again replaces it" rule a single file already follows — and
 *  each such case is listed in `overridden` rather than dropped silently. */
export function mergeParsedFiles(results) {
  const errors = results.filter((r) => r.error).map((r) => ({ fileName: r.fileName, message: r.error }));
  const overridden = [];
  const byComponent = new Map();
  for (const result of results) {
    if (!result.entries) continue;
    for (const entry of result.entries) {
      const tagged = { ...entry, fileName: result.fileName };
      const prior = byComponent.get(entry.component);
      if (prior) overridden.push({ component: entry.component, keptFrom: result.fileName, droppedFrom: prior.fileName });
      byComponent.set(entry.component, tagged);
    }
  }
  return { entries: [...byComponent.values()], errors, overridden };
}

/** The golden template uploaded for a component, or null. Every role gets
 *  the library read-only from /api/state, so this needs no admin check. */
export function goldenTemplateFor(library, component) {
  return (library || []).find((t) => t.component === component) || null;
}

/** Who this component nests under, or null — see componentParents. Raw
 *  lookup with no list-membership check, for callers (like an edit form's
 *  initial value) that want the stored parent regardless of context. */
export function parentOf(store, component) {
  return (store.data.componentParents || {})[component] || null;
}

/** Components nested directly under this one, within one particular list —
 *  a business object's catalog components, or a workspace's structure for
 *  that business object. Arbitrary depth: a child can have children of its
 *  own, found the same way when THAT node renders. */
export function childrenOf(store, components, component) {
  const parents = store.data.componentParents || {};
  return components.filter((c) => parents[c] === component);
}

/** The components in a list that aren't nested under another component also
 *  in that same list — the top of the tree for this particular list. A
 *  parent pointing outside the list (in scope for the catalog generally, but
 *  not included here) is treated as no parent, so the component still
 *  renders instead of getting silently lost. */
export function topLevelOf(store, components) {
  return components.filter((c) => {
    const p = parentOf(store, c);
    return !p || !components.includes(p);
  });
}

/** Read one flag ("active" or "mandatory") for a catalog entry — a module,
 *  a business object, or a component — from store.data.catalogStatus.
 *  Both flags default to true; only an explicit false is ever stored. */
export function catalogFlag(status, field, ...parts) {
  const entry = (status || {})[parts.join("|")];
  return !(entry && entry[field] === false);
}

/** Whether a component is currently referenced anywhere — the same check
 *  the server runs before allowing a delete (see _component_users in
 *  server/api.py), just read-only and computed from data already sent to
 *  the browser, so the catalog can show it without another round trip. */
export function componentUsage(store, module, bo, component) {
  const workspaces = (store.data.workspaces || [])
    .filter((w) => ((w.structure || {})[module] || {})[bo]?.includes(component))
    .map((w) => w.name);
  const rules = (store.data.rules || [])
    .filter((r) => r.scope !== "common" && r.component === component)
    .map((r) => r.name);
  return { workspaces, rules, inUse: workspaces.length > 0 || rules.length > 0 };
}

/** How many of a business object's MANDATORY components are validated —
 *  an admin can mark specific components optional from the HDL Library.
 *  Shown as an indicator in the workspace's HDL structure sidebar only; it
 *  never blocks queueing for cloud upload. A business object with nothing
 *  mandatory in it counts as ready. */
export function boQueueReadiness(store, module, bo, components) {
  const mandatory = components.filter((c) => catalogFlag(store.data.catalogStatus, "mandatory", module, bo, c));
  if (!mandatory.length) {
    return { validated: 0, total: 0, ready: true, mandatoryCount: 0, allCount: components.length };
  }
  const progress = boValidationProgress(mandatory);
  return { ...progress, mandatoryCount: mandatory.length, allCount: components.length };
}
