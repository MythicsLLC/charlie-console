/* Pure helpers for picking a workspace's HDL structure out of the catalog.
 * A selection is a set of component ids; the catalog's own order is kept. */

import { hasTemplate, type Component, type Module } from '../../api/core';

export type Check = 'none' | 'some' | 'all';

export function checkState(ids: number[], selected: ReadonlySet<number>): Check {
  const chosen = ids.filter((id) => selected.has(id)).length;
  if (chosen === 0) return 'none';
  return chosen === ids.length ? 'all' : 'some';
}

/** Tick all of `ids`, or untick them all if they're already all ticked. */
export function toggleAll(ids: number[], selected: ReadonlySet<number>): Set<number> {
  const next = new Set(selected);
  const all = checkState(ids, selected) === 'all';
  for (const id of ids) {
    if (all) next.delete(id);
    else next.add(id);
  }
  return next;
}

export function toggleOne(id: number, selected: ReadonlySet<number>): Set<number> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export const moduleIds = (module: Module) => module.businessObjects.flatMap((bo) => bo.components.map((c) => c.id));

const NONE: ReadonlySet<number> = new Set();

// Whether a workspace can take a component at all is the library's own
// question (`api/core`), and these are the answers a picker needs from it.
export { hasTemplate };

/** Those of `components` a workspace can take. One it already carries counts
 *  whatever the library says now: a template removed afterwards does not
 *  evict a component with rows staged against it. */
export const takeable = (components: Component[], already: ReadonlySet<number> = NONE): Component[] =>
  components.filter((c) => hasTemplate(c) || already.has(c.id));

export const takeableIds = (components: Component[], already?: ReadonlySet<number>): number[] =>
  takeable(components, already).map((c) => c.id);

/** The catalog's components, flat. */
const allComponents = (catalog: Module[]): Component[] =>
  catalog.flatMap((m) => m.businessObjects.flatMap((bo) => bo.components));

/** The selection with anything a workspace cannot take dropped out of it:
 *  cloning offers the source's components, and one of them may have lost its
 *  template since. What is left is what the picker shows ticked, so the
 *  counts, the review step and the request all say the same thing. */
export function onlyTakeable(
  catalog: Module[],
  selected: ReadonlySet<number>,
  already?: ReadonlySet<number>,
): Set<number> {
  if (!catalog.length) return new Set(selected); // nothing loaded yet to judge by
  const ready = new Set(takeableIds(allComponents(catalog), already));
  return new Set([...selected].filter((id) => ready.has(id)));
}

/** The names of the chosen components a workspace cannot take, so the dialog
 *  can say which and why rather than quietly dropping them. */
export function untakeableNames(
  catalog: Module[],
  selected: ReadonlySet<number>,
  already?: ReadonlySet<number>,
): string[] {
  const ready = new Set(takeableIds(allComponents(catalog), already));
  return allComponents(catalog)
    .filter((c) => selected.has(c.id) && !ready.has(c.id))
    .map((c) => c.name);
}

export interface StructureCounts {
  modules: number;
  businessObjects: number;
  components: number;
}

export function countSelection(catalog: Module[], selected: ReadonlySet<number>): StructureCounts {
  let modules = 0;
  let businessObjects = 0;
  let components = 0;
  for (const module of catalog) {
    let moduleHas = false;
    for (const bo of module.businessObjects) {
      const here = bo.components.filter((c) => selected.has(c.id)).length;
      if (here) {
        businessObjects += 1;
        components += here;
        moduleHas = true;
      }
    }
    if (moduleHas) modules += 1;
  }
  return { modules, businessObjects, components };
}
