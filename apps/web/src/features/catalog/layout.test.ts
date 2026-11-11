/* Where the map puts things. This is the arithmetic behind the canvas, so it
 * is tested without one: no DOM, no React, no React Flow. */

import { describe, expect, it } from 'vitest';

import { descendants, layout, NODE_H, NODE_W } from './layout';
import type { BusinessObject, Component } from '../../api/core';

let next = 100;

function component(name: string, parentId: number | null = null): Component {
  return {
    id: next++,
    name,
    mandatory: false,
    parentId,
    workspaceCount: 0,
    ruleCount: 0,
    attributeCount: 4,
    template: null,
  };
}

/** Oracle's own Worker: a Work Relationship holds Work Terms, which hold an
 *  Assignment, with two flat components either side of them. */
function worker(): BusinessObject {
  next = 100;
  const person = component('PersonName');
  const rel = component('Work Relationship');
  const terms = component('Work Terms', rel.id);
  const assignment = component('Assignment', terms.id);
  const contact = component('Contact Info');
  return { id: 10, name: 'Worker', components: [person, rel, terms, assignment, contact] };
}

const byName = (shape: ReturnType<typeof layout>, name: string) => {
  const node = shape.nodes.find((n) => n.name === name);
  if (!node) throw new Error(`${name} is not on the map`);
  return node;
};

describe('the map of a business object', () => {
  it('puts the business object at the root, with every component hanging off it', () => {
    const shape = layout(worker());

    expect(shape.nodes[0]?.id).toBe('bo:10');
    expect(shape.nodes[0]?.kind).toBe('bo');
    expect(shape.nodes).toHaveLength(6); // the object and its five components
    // Every component has an edge from whatever it sits inside.
    expect(shape.edges).toHaveLength(5);
    expect(shape.edges.map((e) => e.source)).toContain('bo:10');
  });

  it('sets x from depth, so a chain of parents reads along one line', () => {
    const shape = layout(worker());

    expect(byName(shape, 'Worker').x).toBe(0);
    expect(byName(shape, 'PersonName').depth).toBe(1);
    expect(byName(shape, 'Work Terms').depth).toBe(2);
    expect(byName(shape, 'Assignment').depth).toBe(3);

    // One column per level, the same width apart each time.
    const step = byName(shape, 'Work Terms').x - byName(shape, 'Work Relationship').x;
    expect(step).toBeGreaterThan(NODE_W);
    expect(byName(shape, 'Assignment').x - byName(shape, 'Work Terms').x).toBe(step);
  });

  it('centres a parent on what is under it rather than giving it a row', () => {
    /* The whole point of the tidy layout: Work Relationship has one child and
     * one grandchild, so all three sit on the same line, and the branch does
     * not push PersonName and Contact Info apart to make room for itself. */
    const shape = layout(worker());

    const rel = byName(shape, 'Work Relationship');
    expect(byName(shape, 'Work Terms').y).toBe(rel.y);
    expect(byName(shape, 'Assignment').y).toBe(rel.y);

    // Three leaves, three rows: PersonName, the branch, Contact Info.
    const rows = [byName(shape, 'PersonName').y, rel.y, byName(shape, 'Contact Info').y];
    expect(rows[0]).toBeLessThan(rows[1]!);
    expect(rows[1]).toBeLessThan(rows[2]!);
    expect(shape.height).toBe(3 * NODE_H + 2 * 14);
  });

  it('centres the object on the components it holds', () => {
    const shape = layout(worker());
    const tops = ['PersonName', 'Work Relationship', 'Contact Info'].map((n) => byName(shape, n).y);
    const middle = (tops[0]! + tops[tops.length - 1]!) / 2;
    expect(byName(shape, 'Worker').y).toBeCloseTo(middle, 5);
  });

  it('reads parents before children, which is what the drag guard relies on', () => {
    const shape = layout(worker());
    const at = (name: string) => shape.nodes.findIndex((n) => n.name === name);
    expect(at('Work Relationship')).toBeLessThan(at('Work Terms'));
    expect(at('Work Terms')).toBeLessThan(at('Assignment'));
  });

  it('draws a business object with nothing in it', () => {
    const shape = layout({ id: 11, name: 'Person', components: [] });
    expect(shape.nodes).toHaveLength(1);
    expect(shape.edges).toHaveLength(0);
    expect(shape.height).toBe(NODE_H);
  });
});

describe('what a component may not be dropped on', () => {
  it('is everything already inside it', () => {
    const shape = layout(worker());
    const rel = byName(shape, 'Work Relationship');
    // Dropping Work Relationship into its own Work Terms would make a loop.
    expect(descendants(shape, rel.id)).toEqual(
      new Set([byName(shape, 'Work Terms').id, byName(shape, 'Assignment').id]),
    );
  });

  it('is nothing at all for a component with no sub-components', () => {
    const shape = layout(worker());
    expect(descendants(shape, byName(shape, 'PersonName').id).size).toBe(0);
  });
});
