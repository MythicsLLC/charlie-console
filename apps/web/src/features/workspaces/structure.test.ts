import { describe, expect, it } from 'vitest';

import type { Module } from '../../api/core';
import { checkState, countSelection, moduleIds, toggleAll, toggleOne } from './structure';

const c = (id: number, name: string) => ({
  id,
  name,
  mandatory: true,
  parentId: null,
  workspaceCount: 0,
  ruleCount: 0,
  attributeCount: 0,
  template: null,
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
