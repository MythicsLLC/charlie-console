import { describe, expect, it } from 'vitest';

import { firstTodoIndex, openingStep, progress, STEPS, stepStatus, validateBlockers, type Facts } from './status';

const fresh = (over: Partial<Facts> = {}): Facts => ({
  component: 'PersonName',
  workbookFile: null,
  sheetRows: null,
  sourceKeys: 0,
  transformedRows: null,
  oracleFetched: false,
  reportMapped: 0,
  activeRules: 0,
  validated: false,
  datReviewed: false,
  ...over,
});

describe('journey status', () => {
  it('has the eight steps of plan §B4, in order', () => {
    expect(STEPS.map((s) => s.short)).toEqual([
      'Customer Data',
      'Attributes',
      'Source keys',
      'Transform',
      'Report map',
      'Rules',
      'Validate',
      'Review',
    ]);
    expect(STEPS.filter((s) => s.required).map((s) => s.id)).toEqual(['customerData', 'keys', 'transform']);
  });

  it('starts a fresh component with to-dos and optionals', () => {
    const f = fresh();
    expect(STEPS.map((s) => stepStatus(s.id, f).state)).toEqual([
      'todo',
      // Attributes asks nothing: the grid is what this workspace loads, and
      // every switch in it is written down as it is thrown.
      'done',
      'todo',
      'todo',
      'optional',
      'optional',
      'todo',
      'todo',
    ]);
    expect(progress(f)).toEqual({ done: 1, total: 8 });
    expect(openingStep(f)).toBe(1);
  });

  it('carries both halves of Report mapping, and only offers the delta report to Assignment', () => {
    // Not Assignment: the delta report is not on offer, so fetching one -
    // which the server cannot report anyway - leaves the step where it was.
    expect(stepStatus('reportMap', fresh()).note).toBe('Optional. Map report columns to attributes.');
    expect(stepStatus('reportMap', fresh({ oracleFetched: true }))).toEqual({
      state: 'optional',
      note: 'Optional. Map report columns to attributes.',
    });

    const assignment = (over: Partial<Facts> = {}) => fresh({ component: 'Assignment', ...over });
    expect(stepStatus('reportMap', assignment())).toEqual({
      state: 'optional',
      note: 'Optional. Fetch a delta report, or map report columns.',
    });
    expect(stepStatus('reportMap', assignment({ oracleFetched: true }))).toEqual({
      state: 'done',
      note: 'Delta report fetched',
    });
    expect(stepStatus('reportMap', assignment({ reportMapped: 3 }))).toEqual({
      state: 'done',
      note: '3 attributes mapped',
    });
    expect(stepStatus('reportMap', assignment({ oracleFetched: true, reportMapped: 1 }))).toEqual({
      state: 'done',
      note: 'Delta report fetched · 1 attribute mapped',
    });
  });

  it('needs a sheet for the component, not just a workbook', () => {
    const noSheet = stepStatus('customerData', fresh({ workbookFile: 'worker.xlsx' }));
    expect(noSheet).toEqual({ state: 'todo', note: 'worker.xlsx has no sheet named PersonName.' });
    const withSheet = stepStatus('customerData', fresh({ workbookFile: 'worker.xlsx', sheetRows: 1 }));
    expect(withSheet).toEqual({ state: 'done', note: 'worker.xlsx · 1 row' });
  });

  it('blocks Validate until the required steps are done', () => {
    expect(validateBlockers(fresh()).map((b) => [b.step, b.label])).toEqual([
      [1, 'Customer Data upload'],
      [3, 'Source key mapping'],
      [4, 'Transformation Excel'],
    ]);
    const ready = fresh({ workbookFile: 'w.xlsx', sheetRows: 2, sourceKeys: 1, transformedRows: 2 });
    expect(validateBlockers(ready)).toEqual([]);
    expect(openingStep(ready)).toBe(7); // nothing left before Validate
  });

  it('counts progress and finds the next to-do', () => {
    const almost = fresh({
      workbookFile: 'w.xlsx',
      sheetRows: 2,
      sourceKeys: 2,
      transformedRows: 2,
      activeRules: 1,
      validated: true,
    });
    expect(progress(almost)).toEqual({ done: 6, total: 8 });
    expect(firstTodoIndex(almost)).toBe(7);
    expect(firstTodoIndex({ ...almost, datReviewed: true })).toBe(-1);
    expect(openingStep({ ...almost, datReviewed: true })).toBe(1);
    expect(validateBlockers({ ...fresh(), validated: true })).toEqual([]);
  });
});
