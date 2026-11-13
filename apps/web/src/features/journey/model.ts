/* Shaping server data for the opened workspace: its slice of the catalog as a
 * tree, and the facts each component's journey status is derived from. */

import type { BusinessObject, Component, Module } from '../../api/core';
import type { ComponentState, Journey, WorkbookInfo } from '../../api/journey';
import type { Facts } from './status';

export interface TreeBo {
  bo: BusinessObject;
  /** Only the components this workspace carries, in catalog order. */
  components: Component[];
}

export interface TreeModule {
  module: Module;
  bos: TreeBo[];
}

export function workspaceTree(catalog: Module[], componentIds: number[]): TreeModule[] {
  const have = new Set(componentIds);
  return catalog
    .map((module) => ({
      module,
      bos: module.businessObjects
        .map((bo) => ({ bo, components: bo.components.filter((c) => have.has(c.id)) }))
        .filter((b) => b.components.length > 0),
    }))
    .filter((m) => m.bos.length > 0);
}

/** Components at the top of a business object here: no parent, or a parent
 *  this workspace doesn't carry. */
export function topLevel(components: Component[]): Component[] {
  const here = new Set(components.map((c) => c.id));
  return components.filter((c) => c.parentId === null || !here.has(c.parentId));
}

export function childrenOf(components: Component[], parent: Component): Component[] {
  return components.filter((c) => c.parentId === parent.id);
}

/** Depth-first, parents before children, for flat lists like the BO screen's. */
export function treeOrder(components: Component[]): Array<{ component: Component; depth: number }> {
  const out: Array<{ component: Component; depth: number }> = [];
  const walk = (c: Component, depth: number) => {
    out.push({ component: c, depth });
    childrenOf(components, c).forEach((k) => walk(k, depth + 1));
  };
  topLevel(components).forEach((c) => walk(c, 0));
  return out;
}

export function stateOf(journey: Journey | undefined, componentId: number): ComponentState | undefined {
  return journey?.components.find((c) => c.componentId === componentId);
}

export function workbookOf(journey: Journey | undefined, boId: number): WorkbookInfo | undefined {
  return journey?.workbooks.find((w) => w.businessObjectId === boId);
}

export function factsFor(component: Component, boId: number, journey: Journey | undefined): Facts {
  const state = stateOf(journey, component.id);
  const book = workbookOf(journey, boId);
  return {
    component: component.name,
    workbookFile: book?.fileName ?? null,
    sheetRows: state?.sheet ? state.sheet.rows : null,
    sourceKeys: state?.sourceKeys.length ?? 0,
    transformedRows: state?.transformedAt ? state.transformedRows : null,
    oracleFetched: !!state?.oracleFetchedAt,
    // The server has no column mapping yet, so the other half of the Report
    // mapping step is the only one with a fact behind it.
    reportMapped: 0,
    activeRules: state?.activeRules ?? 0,
    validated: !!state?.validatedAt,
    datReviewed: !!state?.datReviewedAt,
  };
}
