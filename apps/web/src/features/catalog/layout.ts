/* Where every node of a business object's component map goes.
 *
 * Kept apart from the canvas on purpose: this is the part with the arithmetic
 * in it, and it runs without a DOM, a React tree or React Flow. The canvas
 * draws what this returns and decides nothing about position itself.
 *
 * The shape is a tidy left-to-right tree. Depth sets x, so every component at
 * the same level stands in the same column and the chain from a business
 * object out to its deepest sub-component reads along one line. Only leaves
 * take up vertical room; a parent is centred on the children beneath it, which
 * is what keeps a long branch from pushing its own parent out of line with the
 * rest.
 */

import type { BusinessObject, Component } from '../../api/core';

/** A node's box, and the room between boxes. The canvas uses the same numbers
 *  for its own measurements, so they live here with the layout that spaces
 *  them rather than in a stylesheet the arithmetic cannot read. */
/* Narrow on purpose. A branch four deep has to fit a pane with a sidebar on
   one side and an inspector on the other, and fitting it by zooming out is
   how the names became unreadable. */
export const NODE_W = 186;
export const NODE_H = 54;
const GAP_X = 54;
const GAP_Y = 14;

export type NodeKind = 'bo' | 'component';

export interface MapNode {
  /** `bo:10` or `component:103`, which is also React Flow's node id. */
  id: string;
  kind: NodeKind;
  /** null on the business object at the root. */
  componentId: number | null;
  name: string;
  /** 0 for the business object, 1 for a top-level component, and up. */
  depth: number;
  x: number;
  y: number;
  parent: string | null;
  component: Component | null;
}

export interface MapEdge {
  id: string;
  source: string;
  target: string;
}

export interface MapShape {
  nodes: MapNode[];
  edges: MapEdge[];
  /** The drawing's own size, for fitting the view and sizing the minimap. */
  width: number;
  height: number;
}

export const nodeId = (kind: NodeKind, id: number): string => `${kind}:${id}`;

/** The component a node stands for, or null for the business object. */
export function componentOf(shape: MapShape, id: string | null): Component | null {
  if (!id) return null;
  return shape.nodes.find((n) => n.id === id)?.component ?? null;
}

/** Every node below this one, by id - what a move may not be dropped onto.
 *  A component cannot go inside its own sub-component: the catalog would hold
 *  a loop, and the server refuses it, but the canvas should never offer it.
 *
 *  Walked rather than read off the array in one pass. The array's order is a
 *  layout decision and this is a question about the tree; tying the two
 *  together once meant a grandchild was not counted as being inside. */
export function descendants(shape: MapShape, id: string): Set<string> {
  const kids = new Map<string, string[]>();
  for (const node of shape.nodes) {
    if (node.parent) kids.set(node.parent, [...(kids.get(node.parent) ?? []), node.id]);
  }
  const below = new Set<string>();
  const todo = [...(kids.get(id) ?? [])];
  while (todo.length) {
    const next = todo.pop();
    if (next === undefined || below.has(next)) continue;
    below.add(next);
    todo.push(...(kids.get(next) ?? []));
  }
  return below;
}

/** The chain from the root down to this node, the node itself included.
 *  What the map lights up when something is chosen, so "where does this sit"
 *  is answered by the drawing rather than by reading the trail. */
export function ancestors(shape: MapShape, id: string | null): Set<string> {
  const path = new Set<string>();
  const by = new Map(shape.nodes.map((n) => [n.id, n]));
  for (let at = id; at; at = by.get(at)?.parent ?? null) {
    if (path.has(at)) break; // a loop would hang this; the catalog forbids one
    path.add(at);
  }
  return path;
}

/** The business object and its components, placed. */
export function layout(bo: BusinessObject): MapShape {
  const childrenOf = (parentId: number | null): Component[] => bo.components.filter((c) => c.parentId === parentId);

  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const root = nodeId('bo', bo.id);
  // Where the next leaf goes. Only leaves advance it: a parent is centred on
  // what is under it rather than taking a row of its own.
  let next = 0;
  let deepest = 0;

  /** Places a component and everything under it; answers with the vertical
   *  centre of the subtree, which is what its own parent is centred on. */
  function place(component: Component, depth: number, parent: string): number {
    const id = nodeId('component', component.id);
    const children = childrenOf(component.id);
    deepest = Math.max(deepest, depth);

    let centre: number;
    if (children.length === 0) {
      centre = next + NODE_H / 2;
      next += NODE_H + GAP_Y;
    } else {
      const centres = children.map((child) => place(child, depth + 1, id));
      const first = centres[0] ?? 0;
      const last = centres[centres.length - 1] ?? first;
      centre = (first + last) / 2;
    }

    nodes.push({
      id,
      kind: 'component',
      componentId: component.id,
      name: component.name,
      depth,
      x: depth * (NODE_W + GAP_X),
      y: centre - NODE_H / 2,
      parent,
      component,
    });
    edges.push({ id: `${parent}->${id}`, source: parent, target: id });
    return centre;
  }

  const tops = childrenOf(null);
  const centres = tops.map((c) => place(c, 1, root));
  const first = centres[0] ?? NODE_H / 2;
  const last = centres[centres.length - 1] ?? first;

  // Placing recurses into the children before it can centre their parent, so
  // the array comes out children-first. Depth puts it back: a parent's depth
  // is always less than its children's, and the sort is stable, so siblings
  // keep the order the catalog gave them.
  nodes.sort((a, b) => a.depth - b.depth);
  nodes.unshift({
    id: root,
    kind: 'bo',
    componentId: null,
    name: bo.name,
    depth: 0,
    x: 0,
    y: (first + last) / 2 - NODE_H / 2,
    parent: null,
    component: null,
  });

  return {
    nodes,
    edges,
    width: (deepest + 1) * NODE_W + deepest * GAP_X,
    height: Math.max(next - GAP_Y, NODE_H),
  };
}
