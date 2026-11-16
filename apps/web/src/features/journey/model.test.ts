/* Shaping the catalog for an opened workspace.
 *
 * The workspace carries a subset of the catalog, and every tree on screen is
 * built from that subset: the pane, the business-object screen's flat list,
 * and the facts each component's journey status is derived from. The subset
 * is where the edge cases live - a component whose parent the workspace left
 * behind is still a component someone has to see.
 */

import { describe, expect, it } from 'vitest';

import type { BusinessObject, Component, Module } from '../../api/core';
import type { Journey } from '../../api/journey';
import { childrenOf, factsFor, stateOf, topLevel, treeOrder, workbookOf, workspaceTree } from './model';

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
const PHONE = component(13, 'PersonPhone', 12); // a child of a child
const ASSIGNMENT = component(20, 'Assignment');

const bo = (id: number, name: string, components: Component[]): BusinessObject => ({
  id,
  name,
  components,
});

const CATALOG: Module[] = [
  {
    id: 1,
    name: 'Core HR',
    businessObjects: [bo(5, 'Worker', [WORKER, NAME, EMAIL, PHONE]), bo(6, 'Work Relationship', [ASSIGNMENT])],
  },
  { id: 2, name: 'ORC', businessObjects: [bo(7, 'Requisition', [component(30, 'Requisition')])] },
];

describe('the workspace’s slice of the catalog', () => {
  it('keeps only the components this workspace carries, in catalog order', () => {
    const tree = workspaceTree(CATALOG, [12, 10, 20]);
    expect(tree.map((m) => m.module.name)).toEqual(['Core HR']);
    expect(tree[0]!.bos.map((b) => [b.bo.name, b.components.map((c) => c.name)])).toEqual([
      ['Worker', ['Worker', 'PersonEmail']],
      ['Work Relationship', ['Assignment']],
    ]);
  });

  it('drops a business object the workspace carries nothing from, and then the module', () => {
    // Asking for Assignment alone leaves Worker empty, and ORC untouched.
    const tree = workspaceTree(CATALOG, [20]);
    expect(tree).toHaveLength(1);
    expect(tree[0]!.bos.map((b) => b.bo.name)).toEqual(['Work Relationship']);
  });

  it('is empty when the workspace carries nothing', () => {
    expect(workspaceTree(CATALOG, [])).toEqual([]);
    // And an id no module holds is not an error, it is simply nothing.
    expect(workspaceTree(CATALOG, [999])).toEqual([]);
  });
});

describe('parents and children, within what the workspace carries', () => {
  it('treats a component whose parent was left behind as a top-level one', () => {
    // PersonName's parent is Worker. Without Worker it still has to appear,
    // or the workspace carries a component nothing on screen can reach.
    expect(topLevel([NAME, EMAIL]).map((c) => c.name)).toEqual(['PersonName', 'PersonEmail']);
    expect(topLevel([WORKER, NAME]).map((c) => c.name)).toEqual(['Worker']);
  });

  it('finds the children of one component and nobody else’s', () => {
    expect(childrenOf([WORKER, NAME, EMAIL, PHONE], WORKER).map((c) => c.name)).toEqual(['PersonName', 'PersonEmail']);
    expect(childrenOf([WORKER, NAME, EMAIL, PHONE], EMAIL).map((c) => c.name)).toEqual(['PersonPhone']);
    expect(childrenOf([WORKER, NAME], NAME)).toEqual([]);
  });

  it('walks depth first, parents before children, with the depth of each', () => {
    expect(treeOrder([WORKER, NAME, EMAIL, PHONE])).toEqual([
      { component: WORKER, depth: 0 },
      { component: NAME, depth: 1 },
      { component: EMAIL, depth: 1 },
      { component: PHONE, depth: 2 },
    ]);
  });

  it('still lists everything when the parents are missing', () => {
    // Each orphan is its own root, and PersonPhone stays under PersonEmail.
    expect(treeOrder([EMAIL, PHONE, NAME]).map((n) => [n.component.name, n.depth])).toEqual([
      ['PersonEmail', 0],
      ['PersonPhone', 1],
      ['PersonName', 0],
    ]);
  });
});

const JOURNEY = {
  components: [
    {
      componentId: 11,
      sheet: { rows: 42, name: 'PersonName', matched: true },
      sourceKeys: ['SourceSystemId'],
      transformedAt: '2026-11-16T10:00:00Z',
      transformedRows: 40,
      oracleFetchedAt: null,
      activeRules: 3,
      validatedAt: '2026-11-16T10:05:00Z',
      datReviewedAt: null,
    },
  ],
  workbooks: [{ businessObjectId: 5, fileName: 'Worker.xlsx', uploadedAt: '2026-11-16T09:00:00Z' }],
} as unknown as Journey;

describe('the facts a journey status is read from', () => {
  it('finds the component’s state and the business object’s workbook', () => {
    expect(stateOf(JOURNEY, 11)?.componentId).toBe(11);
    expect(stateOf(JOURNEY, 99)).toBeUndefined();
    expect(workbookOf(JOURNEY, 5)?.fileName).toBe('Worker.xlsx');
    expect(workbookOf(JOURNEY, 6)).toBeUndefined();
  });

  it('answers for a journey that has not arrived yet rather than throwing', () => {
    expect(stateOf(undefined, 11)).toBeUndefined();
    expect(workbookOf(undefined, 5)).toBeUndefined();
  });

  it('reads one component’s facts off the journey', () => {
    expect(factsFor(NAME, 5, JOURNEY)).toEqual({
      component: 'PersonName',
      workbookFile: 'Worker.xlsx',
      sheetRows: 42,
      sourceKeys: 1,
      transformedRows: 40,
      oracleFetched: false,
      reportMapped: 0,
      activeRules: 3,
      validated: true,
      datReviewed: false,
    });
  });

  it('reads a component the journey says nothing about as a component with nothing done', () => {
    // The workbook is the business object's, so it is still named: one
    // workbook covers every component under it, uploaded or not.
    expect(factsFor(EMAIL, 5, JOURNEY)).toEqual({
      component: 'PersonEmail',
      workbookFile: 'Worker.xlsx',
      sheetRows: null,
      sourceKeys: 0,
      transformedRows: null,
      oracleFetched: false,
      reportMapped: 0,
      activeRules: 0,
      validated: false,
      datReviewed: false,
    });
  });

  it('does not count rows for a sheet that was never transformed', () => {
    // `transformedRows` is whatever the last transform left behind; without
    // a `transformedAt` it describes nothing, and the step is not done.
    const stale = {
      components: [
        {
          componentId: 11,
          sheet: null,
          sourceKeys: [],
          transformedAt: null,
          transformedRows: 999,
          oracleFetchedAt: null,
          activeRules: 0,
          validatedAt: null,
          datReviewedAt: null,
        },
      ],
      workbooks: [],
    } as unknown as Journey;
    const facts = factsFor(NAME, 5, stale);
    expect(facts.transformedRows).toBeNull();
    expect(facts.sheetRows).toBeNull();
    expect(facts.workbookFile).toBeNull();
  });
});
