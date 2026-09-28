/* Pure helpers for picking a workspace's HDL structure out of the catalog.
 * A selection is a set of component ids; the catalog's own order is kept. */

import type { Module } from '../../api/core';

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
