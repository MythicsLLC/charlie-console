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
  it('has the nine steps of plan §B4, in order', () => {
    expect(STEPS.map((s) => s.short)).toEqual([
      'Customer Data',
      'Attributes',
      'Source keys',
      'Transform',
      'Oracle',
      'Report map',
      'Rules',
      'Validate',
      'Review',
    ]);
    expect(STEPS.filter((s) => s.required).map((s) => s.id)).toEqual(['customerData', 'keys', 'transform']);
  });

  it('starts a fresh component with to-dos, optionals and a skipped Oracle step', () => {
    const f = fresh();
    expect(STEPS.map((s) => stepStatus(s.id, f).state)).toEqual([
      'todo',
      // Attributes asks nothing: the grid is what this workspace loads, and
      // every switch in it is written down as it is thrown.
      'done',
      'todo',
      'todo',
      'skipped',
      'optional',
      'optional',
      'todo',
      'todo',
    ]);
    expect(progress(f)).toEqual({ done: 2, total: 9 });
    expect(openingStep(f)).toBe(1);
  });

  it('only offers Oracle data for Assignment', () => {
    expect(stepStatus('oracle', fresh({ component: 'Assignment' })).state).toBe('optional');
    expect(stepStatus('oracle', fresh({ component: 'Assignment', oracleFetched: true })).state).toBe('done');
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
    expect(openingStep(ready)).toBe(8); // nothing left before Validate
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
    expect(progress(almost)).toEqual({ done: 7, total: 9 });
    expect(firstTodoIndex(almost)).toBe(8);
    expect(firstTodoIndex({ ...almost, datReviewed: true })).toBe(-1);
    expect(openingStep({ ...almost, datReviewed: true })).toBe(1);
    expect(validateBlockers({ ...fresh(), validated: true })).toEqual([]);
  });
});
