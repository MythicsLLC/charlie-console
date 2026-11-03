/* Walking the HDL structure tree.
 *
 * The pane draws the tree and the arrows walk it, and both read the same
 * list - so what matters here is that the list is what is on screen, and
 * that each key does what a tree's key does.
 */

import { describe, expect, it } from 'vitest';

import type { Component } from '../../api/core';
import type { TreeModule } from './model';
import { boKey, componentKey, flatten, moduleKey, nodesOf, walk, type Open } from './treeNodes';

const component = (id: number, name: string, parentId: number | null = null): Component => ({
  id,
  name,
  mandatory: false,
  parentId,
  workspaceCount: 1,
  ruleCount: 0,
  attributeCount: 0,
  template: null,
});

const WORKER = component(10, 'Worker');
const NAME = component(11, 'PersonName', 10);
const EMAIL = component(12, 'PersonEmail', 10);
const ASSIGNMENT = component(20, 'Assignment');

const TREE: TreeModule[] = [
  {
    module: { id: 1, name: 'Core HR', businessObjects: [] },
    bos: [
      { bo: { id: 5, name: 'Worker', components: [] }, components: [WORKER, NAME, EMAIL] },
      { bo: { id: 6, name: 'Work Relationship', components: [] }, components: [ASSIGNMENT] },
    ],
  },
  {
    module: { id: 2, name: 'ORC', businessObjects: [] },
    bos: [{ bo: { id: 7, name: 'Requisition', components: [] }, components: [] }],
  },
];

const ALL_OPEN: Open = { module: 1, bo: 5, shut: new Set<number>() };
const keys = (open: Open = ALL_OPEN) => flatten(nodesOf(TREE, open)).map((n) => n.key);

describe('what the tree is showing', () => {
  it('is the modules alone until one is opened', () => {
    expect(keys({ module: null, bo: null, shut: new Set() })).toEqual([moduleKey(1), moduleKey(2)]);
  });

  it('opens one module at a time, and one business object inside it', () => {
    expect(keys()).toEqual([
      moduleKey(1),
      boKey(5),
      componentKey(10),
      componentKey(11),
      componentKey(12),
      boKey(6),
      moduleKey(2),
    ]);
  });

  it('shuts a component over its children', () => {
    expect(keys({ ...ALL_OPEN, shut: new Set([10]) })).toEqual([
      moduleKey(1),
      boKey(5),
      componentKey(10),
      boKey(6),
      moduleKey(2),
    ]);
  });

  it('knows how deep each node is, for a screen reader', () => {
    const levels = Object.fromEntries(flatten(nodesOf(TREE, ALL_OPEN)).map((n) => [n.key, n.level]));
    expect(levels[moduleKey(1)]).toBe(1);
    expect(levels[boKey(5)]).toBe(2);
    expect(levels[componentKey(10)]).toBe(3);
    expect(levels[componentKey(11)]).toBe(4);
  });
});

describe('the arrows', () => {
  const rows = flatten(nodesOf(TREE, ALL_OPEN));

  it('walk what is on screen, and stop at both ends', () => {
    expect(walk(rows, moduleKey(1), 'ArrowDown')).toEqual({ to: boKey(5) });
    expect(walk(rows, componentKey(12), 'ArrowDown')).toEqual({ to: boKey(6) });
    expect(walk(rows, moduleKey(1), 'ArrowUp')).toEqual({ to: moduleKey(1) });
    expect(walk(rows, moduleKey(2), 'ArrowDown')).toEqual({ to: moduleKey(2) });
  });

  it('jump to the ends', () => {
    expect(walk(rows, componentKey(11), 'Home')).toEqual({ to: moduleKey(1) });
    expect(walk(rows, componentKey(11), 'End')).toEqual({ to: moduleKey(2) });
  });

  it('open a shut node, and step into an open one', () => {
    const shut = flatten(nodesOf(TREE, { ...ALL_OPEN, shut: new Set([10]) }));
    expect(walk(shut, componentKey(10), 'ArrowRight')).toEqual({ open: componentKey(10) });
    expect(walk(rows, componentKey(10), 'ArrowRight')).toEqual({ to: componentKey(11) });
    // A leaf holds nothing to step into.
    expect(walk(rows, componentKey(11), 'ArrowRight')).toBe(null);
  });

  it('shut an open node, and climb out of a shut one', () => {
    expect(walk(rows, componentKey(10), 'ArrowLeft')).toEqual({ shut: componentKey(10) });
    expect(walk(rows, componentKey(11), 'ArrowLeft')).toEqual({ to: componentKey(10) });
    // Nothing above the top.
    expect(walk(rows, moduleKey(1), 'ArrowLeft')).toEqual({ shut: moduleKey(1) });
  });

  it('says nothing about keys that are not its own', () => {
    expect(walk(rows, moduleKey(1), 'Enter')).toBe(null);
    expect(walk(rows, moduleKey(1), 'a')).toBe(null);
    expect(walk([], null, 'ArrowDown')).toBe(null);
  });

  it('starts at the top when nothing has been walked to yet', () => {
    expect(walk(rows, null, 'ArrowDown')).toEqual({ to: moduleKey(1) });
    expect(walk(rows, null, 'ArrowRight')).toEqual({ to: moduleKey(1) });
  });
});
