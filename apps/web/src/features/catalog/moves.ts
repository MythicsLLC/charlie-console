/* Rearranging the catalog, worked out without a DOM.
 *
 * Order lives per sibling group - what a component's position means is where
 * it sits among the components under the same parent - but the route that
 * takes a new order wants every component of the business object, exactly
 * once, in tree order. So a move is made among siblings and then folded back
 * into the whole tree before it is sent.
 */

import type { BusinessObject, Component } from '../../api/core';

/** Each parent's children, in the order the catalog gives them. */
export function groupsOf(bo: BusinessObject): Map<number | null, number[]> {
  const groups = new Map<number | null, number[]>();
  for (const c of bo.components) groups.set(c.parentId, [...(groups.get(c.parentId) ?? []), c.id]);
  return groups;
}

/** Those groups as one list, parents before their children. */
export function flatten(groups: Map<number | null, number[]>, parent: number | null = null): number[] {
  return (groups.get(parent) ?? []).flatMap((id) => [id, ...flatten(groups, id)]);
}

/** Where a component sits among its own siblings, and how many there are. */
export function placeOf(bo: BusinessObject, component: Component): { at: number; of: number } {
  const siblings = groupsOf(bo).get(component.parentId) ?? [];
  return { at: siblings.indexOf(component.id), of: siblings.length };
}

/** The whole business object's components in tree order, with this one moved
 *  one place up or down among its siblings. Null when there is nowhere to go. */
export function movedBy(bo: BusinessObject, component: Component, step: -1 | 1): number[] | null {
  const groups = groupsOf(bo);
  const siblings = [...(groups.get(component.parentId) ?? [])];
  const at = siblings.indexOf(component.id);
  const other = siblings[at + step];
  const mine = siblings[at];
  if (at < 0 || other === undefined || mine === undefined) return null;
  siblings[at] = other;
  siblings[at + step] = mine;
  groups.set(component.parentId, siblings);
  return flatten(groups);
}

/** The sibling directly above this one, which is what it would nest inside. */
export function above(bo: BusinessObject, component: Component): Component | null {
  const siblings = groupsOf(bo).get(component.parentId) ?? [];
  const at = siblings.indexOf(component.id);
  const id = at > 0 ? siblings[at - 1] : undefined;
  return id === undefined ? null : (bo.components.find((c) => c.id === id) ?? null);
}

/** What a component leaves to when it moves out of its parent: the level
 *  above, which is the parent's own parent - not all the way to the top. */
export function outOf(bo: BusinessObject, component: Component): { parent: Component; to: number | null } | null {
  if (component.parentId === null) return null;
  const parent = bo.components.find((c) => c.id === component.parentId);
  if (!parent) return null;
  return { parent, to: parent.parentId };
}
