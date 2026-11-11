/* Rearranging the catalog. Position means a place among siblings, and the
 * route that takes a new order wants the whole business object in tree order,
 * so most of what is tested here is that fold between the two. */

import { describe, expect, it } from 'vitest';

import { above, flatten, groupsOf, movedBy, outOf, placeOf } from './moves';
import type { BusinessObject, Component } from '../../api/core';

function component(id: number, name: string, parentId: number | null = null): Component {
  return {
    id,
    name,
    mandatory: false,
    parentId,
    workspaceCount: 0,
    ruleCount: 0,
    attributeCount: 0,
    template: null,
  };
}

/* Worker as Oracle has it: two flat components around a branch three deep. */
const WORKER: BusinessObject = {
  id: 10,
  name: 'Worker',
  components: [
    component(1, 'PersonName'),
    component(2, 'Work Relationship'),
    component(3, 'Work Terms', 2),
    component(4, 'Assignment', 3),
    component(5, 'Contact Info'),
  ],
};

const find = (id: number) => WORKER.components.find((c) => c.id === id)!;

describe('the shape of the order', () => {
  it('groups each parent’s children, with the top level under null', () => {
    const groups = groupsOf(WORKER);
    expect(groups.get(null)).toEqual([1, 2, 5]);
    expect(groups.get(2)).toEqual([3]);
    expect(groups.get(3)).toEqual([4]);
  });

  it('flattens back to tree order, parents before their children', () => {
    expect(flatten(groupsOf(WORKER))).toEqual([1, 2, 3, 4, 5]);
  });

  it('says where a component sits among its own siblings', () => {
    expect(placeOf(WORKER, find(5))).toEqual({ at: 2, of: 3 });
    // Inside its parent, not inside the business object.
    expect(placeOf(WORKER, find(3))).toEqual({ at: 0, of: 1 });
  });
});

describe('moving one place', () => {
  it('swaps with the sibling above and hands back the whole object', () => {
    /* The route takes every component once and reads each one's place from
     * where it sits among its siblings, so the branch travels with its
     * parent rather than being left behind at the old index. */
    expect(movedBy(WORKER, find(2), -1)).toEqual([2, 3, 4, 1, 5]);
  });

  it('swaps with the sibling below', () => {
    expect(movedBy(WORKER, find(1), 1)).toEqual([2, 3, 4, 1, 5]);
  });

  it('refuses when there is no sibling that way', () => {
    expect(movedBy(WORKER, find(1), -1)).toBeNull();
    expect(movedBy(WORKER, find(5), 1)).toBeNull();
    // An only child has nowhere to go in either direction.
    expect(movedBy(WORKER, find(3), -1)).toBeNull();
    expect(movedBy(WORKER, find(3), 1)).toBeNull();
  });
});

describe('moving in and out', () => {
  it('nests inside the sibling directly above', () => {
    expect(above(WORKER, find(5))?.name).toBe('Work Relationship');
    expect(above(WORKER, find(1))).toBeNull(); // nothing above the first
  });

  it('moves out to the level above, not all the way to the top', () => {
    // Assignment is inside Work Terms, which is inside Work Relationship -
    // so leaving Work Terms lands it in Work Relationship, not at the top.
    expect(outOf(WORKER, find(4))).toEqual({ parent: find(3), to: 2 });
    // Work Terms leaves Work Relationship for the top level of the object.
    expect(outOf(WORKER, find(3))).toEqual({ parent: find(2), to: null });
  });

  it('has nowhere to go out to from the top level', () => {
    expect(outOf(WORKER, find(1))).toBeNull();
  });
});
