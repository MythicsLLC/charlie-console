/* The island, which is what slow work looks like from any page but its own.
 *
 * Three things are worth holding to: what is written down (a push or a batch
 * of reports survives a reload because the server carries on without this
 * tab; a call in flight does not, because its request died with the page),
 * what the island says about each kind of work at each point (and what it
 * refuses to say - there is no progress bar for a step Oracle counts nothing
 * in, and none for a single report BI Publisher says nothing about), and that
 * saying it again changes nothing. The last one matters more than it looks:
 * the island is re-asserted every two seconds for minutes on end, and a pill
 * that redrew itself each time would be a flickering pill. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Load, LoadItem } from '../api/reports';
import type { Upload } from '../api/uploads';
import { batchKey, beginWork, clearWork, endWork, liveWork, pushKey, settleWork, type Work } from '../lib/liveWork';
import { islandFor, pushProgress, resetIsland, syncIsland, type Watched } from './island';

/** Every call made to dynaura, in order. */
const pill = vi.hoisted(() => ({ calls: [] as Array<{ fn: string; options: Record<string, unknown> }> }));

vi.mock('dynaura', () => {
  const log =
    (fn: string) =>
    (options: Record<string, unknown>): string => {
      pill.calls.push({ fn, options });
      return String(options.id ?? fn);
    };
  return {
    dynaura: {
      live: log('live'),
      success: log('success'),
      warning: log('warning'),
      error: log('error'),
      info: log('info'),
      dismiss: (id: string) => pill.calls.push({ fn: 'dismiss', options: { id } }),
    },
  };
});

const STARTED = '2026-11-17T09:00:00.000Z';

/** A push part way through its import: the one state the island can draw a
 *  real bar for. */
const IMPORTING: Upload = {
  id: 90,
  workspaceId: 4,
  workspaceName: 'Acme go-live',
  businessObjectId: 7,
  businessObject: 'Worker',
  module: 'Core HR',
  podId: 3,
  podName: 'Acme DEV',
  fileName: 'Worker.dat',
  status: 'In progress',
  phase: 'Import',
  fileAction: 'IMPORT_AND_LOAD',
  canLoad: false,
  steps: [
    { key: 'build', label: 'Build the file', state: 'done', finishedAt: STARTED, detail: '' },
    { key: 'ucm', label: 'Upload to UCM', state: 'done', finishedAt: STARTED, detail: '' },
    { key: 'submit', label: 'Submit the data set', state: 'done', finishedAt: STARTED, detail: '' },
    { key: 'import', label: 'Import', state: 'running', finishedAt: null, detail: '40 of 72 imported · 55%' },
    { key: 'load', label: 'Load', state: 'waiting', finishedAt: null, detail: '' },
    { key: 'report', label: 'Error report', state: 'waiting', finishedAt: null, detail: '' },
  ],
  counts: { records: 72, imported: 40, loaded: 0, errors: 0 },
  contentId: 'UCMFA00123',
  requestId: '300100200300',
  error: '',
  startedBy: 'user',
  startedAt: STARTED,
  finishedAt: null,
  durationSeconds: null,
  canCancel: false,
  archive: null,
};

/** The same push waiting on UCM, where nothing is counted yet. */
const UPLOADING: Upload = {
  ...IMPORTING,
  phase: 'Upload to UCM',
  steps: IMPORTING.steps.map((s) => ({
    ...s,
    state: s.key === 'ucm' ? 'running' : s.key === 'build' ? 'done' : 'waiting',
  })),
  counts: { records: 72, imported: 0, loaded: 0, errors: 0 },
};

const PUSH: Work = {
  key: pushKey(IMPORTING.id),
  title: 'Pushing Worker.dat',
  detail: 'Acme DEV · Import',
  where: '/workspaces/4?bo=7#upload-to-cloud',
  startedAt: Date.parse(STARTED),
  follow: { kind: 'upload', id: IMPORTING.id },
};

const watching = (upload: Upload, work: Work = PUSH): Watched[] => [{ ...work, upload }];

const item = (over: Partial<LoadItem> = {}): LoadItem => ({
  id: 1,
  reportId: 11,
  reportName: 'Lookup Values',
  category: 'lookup',
  tableName: 'rpt_lookup_values',
  status: 'Running',
  rows: 0,
  error: '',
  startedAt: STARTED,
  finishedAt: null,
  ...over,
});

/** Nine reports on a pod, two of them through. The worker runs them one at a
 *  time, which is the only count there is. */
const BATCH: Load = {
  id: 55,
  podId: 3,
  kind: 'load',
  status: 'In progress',
  error: '',
  startedBy: 'user',
  startedAt: STARTED,
  finishedAt: null,
  done: 2,
  total: 9,
  rows: 1204,
  finished: false,
  items: [item()],
  preview: null,
};

const LOAD: Work = {
  key: batchKey(BATCH.id),
  title: 'Loading reference data',
  detail: 'Acme DEV',
  where: '/pods?find=Acme%20DEV',
  startedAt: Date.parse(STARTED),
  follow: { kind: 'load', id: BATCH.id, podId: BATCH.podId },
};

const loading = (load: Load, work: Work = LOAD): Watched[] => [{ ...work, load }];

beforeEach(() => {
  clearWork();
  resetIsland();
  pill.calls = [];
});

afterEach(() => {
  resetIsland();
  clearWork();
});

describe('what is watched', () => {
  it('writes a push down and leaves a call in flight out', () => {
    beginWork({ ...PUSH });
    beginWork({ key: 'validate:2', title: 'Validating Worker', detail: '', where: '/workspaces/4', follow: null });

    expect(liveWork().map((w) => w.key)).toEqual([pushKey(90), 'validate:2']);
    // A reload ends the request a call was waiting on, so following it after
    // one would be following nothing. The push carries on at the server.
    const kept = JSON.parse(localStorage.getItem('charlie-live-work') ?? '[]') as Work[];
    expect(kept.map((w) => w.key)).toEqual([pushKey(90)]);
  });

  it('picks a recent push back up after a reload, and drops a stale one', async () => {
    const fresh = { ...PUSH, startedAt: Date.now() - 60_000 };
    const stale = {
      ...PUSH,
      key: pushKey(12),
      follow: { kind: 'upload', id: 12 },
      startedAt: Date.now() - 20 * 60 * 60 * 1000,
    };
    localStorage.setItem('charlie-live-work', JSON.stringify([fresh, stale]));

    vi.resetModules();
    const reloaded = (await import('../lib/liveWork')) as typeof import('../lib/liveWork');

    expect(reloaded.liveWork().map((w) => w.key)).toEqual([pushKey(90)]);
  });

  it('shows the same work once, however often it is started', () => {
    beginWork({ ...PUSH });
    beginWork({ ...PUSH, detail: 'Acme DEV · Load' });

    expect(liveWork()).toHaveLength(1);
    expect(liveWork()[0]!.detail).toBe('Acme DEV · Load');

    endWork(PUSH.key);
    expect(liveWork()).toEqual([]);
    expect(localStorage.getItem('charlie-live-work')).toBeNull();
  });
});

describe('what the island says about a push', () => {
  it('names the file, the pod and the step Oracle is on', () => {
    const state = islandFor(watching(IMPORTING))!;

    expect(state.type).toBe('live');
    expect(state.title).toBe('Pushing Worker.dat');
    expect(state.detail).toBe('Acme DEV · Import');
    expect(state.progress).toBeCloseTo(40 / 72);
    expect(state.done).toBeNull();
  });

  it('draws no bar for a step that counts nothing', () => {
    // Oracle says nothing about how far it has got with a file it is still
    // taking, so neither does the island: the step and its clock, and no
    // bar creeping along on its own.
    expect(pushProgress(UPLOADING)).toBeNull();
    const state = islandFor(watching(UPLOADING))!;
    expect(state.progress).toBeNull();
    expect(state.detail).toBe('Acme DEV · Upload to UCM');
  });

  it('counts the load once the load is the step running', () => {
    const loading: Upload = {
      ...IMPORTING,
      phase: 'Load',
      steps: IMPORTING.steps.map((s) => ({
        ...s,
        state: s.key === 'load' ? 'running' : s.key === 'report' ? 'waiting' : 'done',
      })),
      counts: { records: 72, imported: 72, loaded: 18, errors: 0 },
    };

    expect(pushProgress(loading)).toBeCloseTo(18 / 72);
  });

  it('reports a load that is through, and stops watching it', () => {
    const done: Upload = {
      ...IMPORTING,
      status: 'Succeeded',
      phase: 'Load',
      counts: { records: 72, imported: 72, loaded: 72, errors: 0 },
      finishedAt: '2026-11-17T09:04:00.000Z',
      durationSeconds: 240,
    };
    const state = islandFor(watching(done))!;

    expect(state.type).toBe('success');
    expect(state.title).toBe('Loaded Worker.dat');
    expect(state.detail).toBe('Acme DEV · 72 loaded');
    expect(state.progress).toBeNull();
    expect(state.done).toBe(PUSH.key);
  });

  it('says a data set was imported and not loaded, because that is a different thing', () => {
    const imported: Upload = {
      ...IMPORTING,
      status: 'Succeeded',
      fileAction: 'IMPORT_ONLY',
      canLoad: true,
      counts: { records: 72, imported: 72, loaded: 0, errors: 0 },
      finishedAt: '2026-11-17T09:03:00.000Z',
    };
    const state = islandFor(watching(imported))!;

    expect(state.type).toBe('success');
    expect(state.title).toBe('Imported Worker.dat');
    expect(state.detail).toBe('Acme DEV · 72 imported, not loaded');
  });

  it('warns when Oracle loaded the file and had something to say about it', () => {
    const errors: Upload = {
      ...IMPORTING,
      status: 'Completed with errors',
      counts: { records: 72, imported: 72, loaded: 70, errors: 2 },
      finishedAt: '2026-11-17T09:05:00.000Z',
    };
    const state = islandFor(watching(errors))!;

    expect(state.type).toBe('warning');
    expect(state.title).toBe('Worker.dat: Oracle reported errors');
    expect(state.detail).toBe('Acme DEV · 70 loaded · 2 in error');
  });

  it('carries the server’s own sentence when a push fails', () => {
    const failed: Upload = {
      ...IMPORTING,
      status: 'Failed',
      error: 'Load: the pod answered 404 for RequestId 300100200300',
      finishedAt: '2026-11-17T09:02:00.000Z',
    };
    const state = islandFor(watching(failed))!;

    expect(state.type).toBe('error');
    expect(state.title).toBe('Could not push Worker.dat');
    expect(state.detail).toContain('the pod answered 404');
  });

  it('shows a call in flight as the caller described it', () => {
    const call: Work = {
      key: 'validate:2',
      title: 'Validating Worker',
      detail: 'Every check, over the records as they stand',
      where: '/workspaces/4?c=2&step=7',
      startedAt: Date.parse(STARTED),
      follow: null,
    };
    const state = islandFor([call])!;

    expect(state.type).toBe('live');
    expect(state.title).toBe('Validating Worker');
    expect(state.progress).toBeNull();
    expect(state.where).toBe(call.where);
  });

  it('says how a call went, in the island the call was being watched in', () => {
    const call: Work = {
      key: 'transform:2',
      title: 'Transforming PersonName',
      detail: 'Reshaping the customer workbook',
      where: '/workspaces/4?c=2&step=4',
      startedAt: Date.parse(STARTED),
      follow: null,
    };
    const ok = islandFor([{ ...call, outcome: { ok: true, message: 'Transformed 6 rows' } }])!;

    // The sentence is the news, and it is the same one the toast carries.
    // Nothing is gained by a second line saying a transform was running.
    expect(ok.type).toBe('success');
    expect(ok.title).toBe('Transformed 6 rows');
    expect(ok.detail).toBe('');
    expect(ok.done).toBe('transform:2');

    const failed = islandFor([{ ...call, outcome: { ok: false, message: 'PersonName has no sheet' } }])!;
    // A message on its own does not always say what it was answering, so a
    // failure keeps the name of what was being done.
    expect(failed.type).toBe('error');
    expect(failed.title).toBe('Transforming PersonName');
    expect(failed.detail).toBe('PersonName has no sheet');
  });

  it('names the one that has been running longest and counts the rest', () => {
    const later: Work = {
      key: 'pod-test:3',
      title: 'Testing Acme DEV',
      detail: 'Signing in to Oracle HCM',
      where: '/pods',
      startedAt: Date.parse(STARTED) + 30_000,
      follow: null,
    };
    const state = islandFor([...watching(IMPORTING), later])!;

    expect(state.title).toBe('Pushing Worker.dat');
    expect(state.detail).toBe('Acme DEV · Import · and 1 more');
    expect(state.where).toBe(PUSH.where);
  });

  it('is nothing at all when nothing is running', () => {
    expect(islandFor([])).toBeNull();
  });
});

describe('what the island says about a batch of reports', () => {
  it('counts the reports that are through and names the one running', () => {
    const state = islandFor(loading(BATCH))!;

    expect(state.type).toBe('live');
    expect(state.title).toBe('Loading reference data');
    expect(state.detail).toBe('2 of 9 reports · Lookup Values');
    expect(state.progress).toBeCloseTo(2 / 9);
    expect(state.done).toBeNull();
  });

  it('says the worker has not picked it up yet, rather than nothing', () => {
    const queued: Load = { ...BATCH, status: 'Queued', done: 0, items: [item({ status: 'Queued' })] };
    expect(islandFor(loading(queued))!.detail).toBe('0 of 9 reports · Queued for the worker');
  });

  it('draws no bar for one report, because BI Publisher reports nothing', () => {
    // A try is one report somebody asked to see. There is nothing to count
    // until it is done, so the island carries the clock and the name.
    const one: Load = { ...BATCH, kind: 'try', total: 1, done: 0, rows: 0 };
    const state = islandFor(loading(one))!;

    expect(state.progress).toBeNull();
    expect(state.detail).toBe('Lookup Values');
  });

  it('reports a pod’s reference data, and stops watching the batch', () => {
    const done: Load = {
      ...BATCH,
      status: 'Succeeded',
      done: 9,
      finished: true,
      finishedAt: '2026-11-17T10:12:00.000Z',
      items: [item({ status: 'Succeeded', rows: 1204, finishedAt: '2026-11-17T10:12:00.000Z' })],
    };
    const state = islandFor(loading(done))!;

    expect(state.type).toBe('success');
    expect(state.title).toBe('Loaded 9 reports from Acme DEV');
    expect(state.detail).toBe('1,204 rows');
    expect(state.done).toBe(LOAD.key);
  });

  it('counts what a tried report returned, which is what was asked', () => {
    const tried: Load = {
      ...BATCH,
      kind: 'try',
      status: 'Succeeded',
      total: 1,
      done: 1,
      rows: 40,
      finished: true,
      items: [item({ status: 'Succeeded', rows: 40 })],
      preview: { table: 'rpt_lookup_values', columns: [], rows: [], total: 40 },
    };
    const state = islandFor(loading(tried))!;

    expect(state.type).toBe('success');
    expect(state.title).toBe('Lookup Values: 40 rows');
    expect(state.detail).toBe('Acme DEV');
  });

  it('warns about the reports that did not arrive, and keeps the rows that did', () => {
    const partial: Load = {
      ...BATCH,
      status: 'Completed with errors',
      done: 9,
      finished: true,
      items: [item({ status: 'Succeeded', rows: 1204 }), item({ id: 2, status: 'Failed', error: 'BIP timed out' })],
    };
    const state = islandFor(loading(partial))!;

    expect(state.type).toBe('warning');
    expect(state.title).toBe('1 report did not arrive from Acme DEV');
    expect(state.detail).toBe('1,204 rows loaded by the rest');
  });

  it('carries the reason a batch failed, the pod’s own or the report’s', () => {
    const failed: Load = {
      ...BATCH,
      status: 'Failed',
      finished: true,
      items: [item({ status: 'Failed', error: 'BI Publisher answered 401' })],
    };
    const state = islandFor(loading(failed))!;

    expect(state.type).toBe('error');
    expect(state.title).toBe('Could not load reference data from Acme DEV');
    expect(state.detail).toBe('BI Publisher answered 401');
  });

  it('says a batch was stopped, and how far it got first', () => {
    const stopped: Load = { ...BATCH, status: 'Cancelled', finished: true, items: [item({ status: 'Cancelled' })] };
    const state = islandFor(loading(stopped))!;

    expect(state.type).toBe('info');
    expect(state.title).toBe('Stopped: Reference data');
    expect(state.detail).toBe('1,204 rows loaded first · Acme DEV');
  });

  it('writes a batch down, so a reload picks it back up', () => {
    beginWork({ ...LOAD });
    const kept = JSON.parse(localStorage.getItem('charlie-live-work') ?? '[]') as Work[];

    expect(kept.map((w) => w.follow)).toEqual([{ kind: 'load', id: 55, podId: 3 }]);
  });

  it('follows a push and a batch at once, naming the older and counting the other', () => {
    const later: Work = { ...LOAD, startedAt: Date.parse(STARTED) + 60_000 };
    const state = islandFor([...watching(IMPORTING), { ...later, load: BATCH }])!;

    expect(state.title).toBe('Pushing Worker.dat');
    expect(state.detail).toBe('Acme DEV · Import · and 1 more');
  });
});

describe('the island on screen', () => {
  it('is asserted once for one state, and follows the counts without redrawing', () => {
    syncIsland(watching(IMPORTING));
    syncIsland(watching(IMPORTING));
    expect(pill.calls).toHaveLength(1);
    expect(pill.calls[0]!.fn).toBe('live');
    expect(pill.calls[0]!.options).toMatchObject({ id: 'oracle-work', title: 'Pushing Worker.dat', duration: null });

    // Two seconds later, eight more records in. The same island, told a new
    // number - and the same payload otherwise, which is what lets dynaura
    // move the bar in place instead of starting the pill again.
    const on = { ...IMPORTING, counts: { ...IMPORTING.counts, imported: 48 } };
    syncIsland(watching(on));
    expect(pill.calls).toHaveLength(2);
    expect(pill.calls[1]!.options.progress).toBeCloseTo(48 / 72);
    expect(pill.calls[1]!.options.button).toBe(pill.calls[0]!.options.button);
    expect(pill.calls[1]!.options.onClick).toBe(pill.calls[0]!.options.onClick);
  });

  it('holds an outcome on screen, and stops watching the push that caused it', () => {
    beginWork({ ...PUSH });
    const loaded: Upload = { ...IMPORTING, status: 'Succeeded', finishedAt: '2026-11-17T09:04:00.000Z' };
    const now = Date.now();

    syncIsland(watching(loaded), now);
    expect(pill.calls.map((c) => c.fn)).toEqual(['success']);
    expect(liveWork()).toEqual([]);

    // A second push is running, and may not take the island off the one that
    // just finished: the end of a load is what somebody was waiting for.
    const second: Work = { ...PUSH, key: pushKey(91), follow: { kind: 'upload', id: 91 }, startedAt: now };
    syncIsland([{ ...second, upload: { ...IMPORTING, id: 91 } }], now + 1000);
    expect(pill.calls).toHaveLength(1);

    // Once it has had its few seconds, the live one takes over.
    syncIsland([{ ...second, upload: { ...IMPORTING, id: 91 } }], now + 7000);
    expect(pill.calls.map((c) => c.fn)).toEqual(['success', 'live']);
  });

  it('stays off once it has been swiped away, until the push moves on', () => {
    syncIsland(watching(IMPORTING));
    const swipe = pill.calls[0]!.options.onDismiss as (reason: string) => void;
    swipe('swipe');

    // Still importing, still watched, and not put back: the swipe was about
    // this state of it, not about the push.
    syncIsland(watching({ ...IMPORTING, counts: { ...IMPORTING.counts, imported: 60 } }));
    expect(pill.calls).toHaveLength(1);

    // The load is a different thing to say, so it is said.
    const loading: Upload = {
      ...IMPORTING,
      phase: 'Load',
      steps: IMPORTING.steps.map((s) => ({ ...s, state: s.key === 'load' ? 'running' : 'done' })),
      counts: { records: 72, imported: 72, loaded: 4, errors: 0 },
    };
    syncIsland(watching(loading));
    expect(pill.calls).toHaveLength(2);
    expect(pill.calls[1]!.options.description).toBe('Acme DEV · Load');
  });

  it('keeps an outcome up after the push it reported has stopped being watched', () => {
    beginWork({ ...PUSH });
    const loaded: Upload = { ...IMPORTING, status: 'Succeeded', finishedAt: '2026-11-17T09:04:00.000Z' };
    const now = Date.now();

    syncIsland(watching(loaded), now);
    // Reporting it is what stops it being watched, so the very next tick has
    // nothing in it. That is not a reason to take the answer off the screen.
    syncIsland([], now + 100);
    expect(pill.calls.map((c) => c.fn)).toEqual(['success']);

    syncIsland([], now + 6001);
    expect(pill.calls.map((c) => c.fn)).toEqual(['success', 'dismiss']);
  });

  it('takes the island away when the work is over without an outcome to report', () => {
    const call: Work = { ...PUSH, key: 'transform:2', follow: null };
    syncIsland([call]);
    syncIsland([]);

    expect(pill.calls.map((c) => c.fn)).toEqual(['live', 'dismiss']);
  });

  it('holds a call’s success as long as a push’s, and then lets go of it', () => {
    const call: Work = { ...PUSH, key: 'validate:2', follow: null, where: '/workspaces/4?c=2' };
    const now = Date.now();
    beginWork(call);

    syncIsland([call], now);
    settleWork(call.key, { ok: true, message: 'Validated PersonName: nothing flagged.' });
    syncIsland([{ ...call, outcome: { ok: true, message: 'Validated PersonName: nothing flagged.' } }], now + 400);

    expect(pill.calls.map((c) => c.fn)).toEqual(['live', 'success']);
    expect(pill.calls[1]!.options.title).toBe('Validated PersonName: nothing flagged.');
    expect(pill.calls[1]!.options.duration).toBe(6000);
    // Reporting it is what ends it; nothing is left watching.
    expect(liveWork()).toEqual([]);

    // Six seconds from when it was said, not from when the call started.
    syncIsland([], now + 400 + 6001);
    expect(pill.calls.map((c) => c.fn)).toEqual(['live', 'success', 'dismiss']);
  });

  it('offers Open only when Open would go somewhere else', () => {
    // jsdom is on "/", so a push on a workspace page is somewhere to go.
    syncIsland(watching(IMPORTING));
    expect(pill.calls[0]!.options.button).toBeTruthy();

    resetIsland();
    pill.calls = [];
    const here: Work = { ...PUSH, key: 'validate:2', follow: null, where: location.pathname };
    syncIsland([here]);
    expect(pill.calls[0]!.options.button).toBeUndefined();
  });
});
