import { describe, expect, it } from 'vitest';

import type { Module } from '../../api/core';
import {
  checkState,
  countSelection,
  hasTemplate,
  moduleIds,
  onlyTakeable,
  takeableIds,
  toggleAll,
  toggleOne,
  untakeableNames,
} from './structure';

const c = (id: number, name: string, ready = true) => ({
  id,
  name,
  mandatory: true,
  parentId: null,
  workspaceCount: 0,
  ruleCount: 0,
  attributeCount: 0,
  // A component is ready for a workspace once its golden template is in the
  // library; the summary itself is only what the library shows about it.
  template: ready ? { fileName: `${name}.dat`, attributeCount: 3, uploadedAt: '2026-01-01T00:00:00Z' } : null,
});
const CATALOG: Module[] = [
  {
    id: 1,
    name: 'Core HR',
    businessObjects: [
      { id: 10, name: 'Worker', components: [c(1, 'PersonName'), c(2, 'Assignment')] },
      { id: 11, name: 'Organization', components: [c(3, 'Department')] },
    ],
  },
  { id: 2, name: 'Payroll', businessObjects: [{ id: 20, name: 'Payroll Setup', components: [c(4, 'ElementEntry')] }] },
];

describe('structure selection', () => {
  it('reports none, some or all', () => {
    expect(checkState([1, 2], new Set())).toBe('none');
    expect(checkState([1, 2], new Set([1]))).toBe('some');
    expect(checkState([1, 2], new Set([1, 2, 9]))).toBe('all');
  });

  it('ticks a whole group, or clears it when already full', () => {
    const ids = moduleIds(CATALOG[0]!);
    expect([...toggleAll(ids, new Set([1]))].sort()).toEqual([1, 2, 3]);
    expect([...toggleAll(ids, new Set([1, 2, 3, 4]))]).toEqual([4]);
  });

  it('toggles single components without touching the input', () => {
    const before = new Set([1]);
    expect([...toggleOne(2, before)].sort()).toEqual([1, 2]);
    expect([...toggleOne(1, before)]).toEqual([]);
    expect([...before]).toEqual([1]);
  });

  it('counts modules, business objects and components that carry a pick', () => {
    expect(countSelection(CATALOG, new Set([1, 2, 4]))).toEqual({ modules: 2, businessObjects: 2, components: 3 });
    expect(countSelection(CATALOG, new Set())).toEqual({ modules: 0, businessObjects: 0, components: 0 });
  });
});

describe('what a workspace can take', () => {
  // Department has no template in the library, so there is nothing for a
  // workspace to load from it.
  const LIBRARY: Module[] = [
    {
      id: 1,
      name: 'Core HR',
      businessObjects: [
        { id: 10, name: 'Worker', components: [c(1, 'PersonName'), c(2, 'Assignment')] },
        { id: 11, name: 'Organization', components: [c(3, 'Department', false)] },
      ],
    },
  ];
  const components = LIBRARY[0]!.businessObjects.flatMap((bo) => bo.components);

  it('is ready once the golden template is in', () => {
    expect(hasTemplate(components[0]!)).toBe(true);
    expect(hasTemplate(components[2]!)).toBe(false);
  });

  it('offers only the ready ones, and whatever is already carried', () => {
    expect(takeableIds(components)).toEqual([1, 2]);
    // A template removed from the library does not evict a component that is
    // already loading here.
    expect(takeableIds(components, new Set([3]))).toEqual([1, 2, 3]);
  });

  it('drops what cannot be taken out of a selection, and names it', () => {
    expect([...onlyTakeable(LIBRARY, new Set([1, 3]))]).toEqual([1]);
    expect(untakeableNames(LIBRARY, new Set([1, 3]))).toEqual(['Department']);
    // Nothing to judge by yet: an empty catalog is still loading, and
    // pruning there would empty a clone's selection for a moment.
    expect([...onlyTakeable([], new Set([1, 3]))]).toEqual([1, 3]);
    expect(untakeableNames(LIBRARY, new Set([1, 3]), new Set([3]))).toEqual([]);
  });
});
