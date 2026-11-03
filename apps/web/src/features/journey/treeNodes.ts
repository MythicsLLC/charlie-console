/* What the HDL structure pane is showing, as one list of nodes.
 *
 * The pane draws a tree and the keyboard walks it, and those are two readings
 * of the same thing: which nodes are on screen, in which order, how deep each
 * one is, and what it is holding. Derived once here, so an arrow key cannot
 * land somewhere the tree does not draw - which is what happens when the
 * walking is written a second time against the same conditions.
 *
 * Pure, so the walking can be checked without rendering anything.
 */

import type { BusinessObject, Component, Module } from '../../api/core';
import { childrenOf, topLevel, type TreeModule } from './model';

export interface Node {
  /** Unique across the tree, and what the DOM is addressed by. */
  key: string;
  level: number;
  parent: string | null;
  /** Whether it holds anything, and whether that is shown. A node that holds
   *  nothing is neither open nor shut. */
  expandable: boolean;
  expanded: boolean;
  children: Node[];
  item:
    | { kind: 'module'; module: Module }
    | { kind: 'bo'; bo: BusinessObject; components: Component[] }
    | { kind: 'component'; component: Component; boId: number; siblings: Component[] };
}

export const moduleKey = (id: number): string => `m${id}`;
export const boKey = (id: number): string => `b${id}`;
export const componentKey = (id: number): string => `c${id}`;

/** How the pane is folded open at the moment. */
export interface Open {
  /** The one module whose business objects are shown; the tree is an
   *  accordion at that level. */
  module: number | null;
  /** The one business object whose components are shown: the selected one. */
  bo: number | null;
  /** The components somebody has shut. Everything else is open, because a
   *  component holding children is almost always worth seeing into. */
  shut: ReadonlySet<number>;
}

/** The tree as it stands, nested. */
export function nodesOf(tree: TreeModule[], open: Open): Node[] {
  const component = (c: Component, siblings: Component[], boId: number, level: number, parent: string): Node => {
    const kids = childrenOf(siblings, c);
    const expanded = kids.length > 0 && !open.shut.has(c.id);
    const key = componentKey(c.id);
    return {
      key,
      level,
      parent,
      expandable: kids.length > 0,
      expanded,
      children: expanded ? kids.map((k) => component(k, siblings, boId, level + 1, key)) : [],
      item: { kind: 'component', component: c, boId, siblings },
    };
  };

  return tree.map(({ module, bos }) => {
    const expanded = open.module === module.id;
    const key = moduleKey(module.id);
    return {
      key,
      level: 1,
      parent: null,
      expandable: true,
      expanded,
      children: expanded
        ? bos.map(({ bo, components }) => {
            const boOpen = open.bo === bo.id;
            const boId = boKey(bo.id);
            return {
              key: boId,
              level: 2,
              parent: key,
              expandable: components.length > 0,
              expanded: boOpen && components.length > 0,
              children:
                boOpen && components.length > 0
                  ? topLevel(components).map((c) => component(c, components, bo.id, 3, boId))
                  : [],
              item: { kind: 'bo' as const, bo, components },
            };
          })
        : [],
      item: { kind: 'module', module },
    };
  });
}

/** Every node on screen, in the order the eye reads them: what an arrow key
 *  steps through. */
export function flatten(nodes: Node[]): Node[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

/** Where a key takes the walk from `at`, or null where it goes nowhere.
 *
 *  A tree's own keys: the arrows walk what is on screen, Left shuts a node
 *  or climbs out of it, Right opens one or steps into it, and Home and End
 *  jump to the ends. Enter and Space are the node's own business - they
 *  choose it - and are not answered here.
 */
export function walk(
  rows: Node[],
  at: string | null,
  key: string,
): { to?: string; open?: string; shut?: string } | null {
  if (!rows.length) return null;
  const index = rows.findIndex((row) => row.key === at);
  const here = index === -1 ? null : rows[index]!;
  switch (key) {
    case 'ArrowDown':
      return { to: rows[Math.min(rows.length - 1, index + 1)]!.key };
    case 'ArrowUp':
      return { to: rows[Math.max(0, index - 1)]?.key ?? rows[0]!.key };
    case 'Home':
      return { to: rows[0]!.key };
    case 'End':
      return { to: rows[rows.length - 1]!.key };
    case 'ArrowRight':
      if (!here) return { to: rows[0]!.key };
      if (here.expandable && !here.expanded) return { open: here.key };
      // Already open: into it, which is the next row down by definition.
      return here.expanded && here.children.length ? { to: here.children[0]!.key } : null;
    case 'ArrowLeft':
      if (!here) return null;
      if (here.expandable && here.expanded) return { shut: here.key };
      return here.parent ? { to: here.parent } : null;
    default:
      return null;
  }
}
