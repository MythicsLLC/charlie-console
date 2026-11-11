import { describe, expect, it } from 'vitest';

import type { Upload, UploadStatus } from '../../api/uploads';
import {
  breakdown,
  byDay,
  chartBars,
  dayHeading,
  greeting,
  headline,
  objects,
  podHealth,
  summary,
  team,
} from './model';

const NOW = new Date(2026, 8, 30, 15, 0, 0);
const at = (daysAgo: number, hour = 10) => new Date(2026, 8, 30 - daysAgo, hour, 0, 0).toISOString();

let nextId = 1;
function push(status: UploadStatus, over: Partial<Upload> = {}): Upload {
  return {
    id: nextId++,
    workspaceId: 1,
    workspaceName: 'ACME UAT Migration',
    businessObjectId: 1,
    businessObject: 'Worker',
    module: 'Core HR',
    podId: 1,
    podName: 'ACME-UAT',
    fileName: 'Worker.dat',
    status,
    phase: 'Load',
    fileAction: 'IMPORT_AND_LOAD',
    canLoad: false,
    steps: [],
    counts: { records: 10, imported: 10, loaded: 10, errors: 0 },
    contentId: '',
    requestId: '',
    error: '',
    startedBy: 'admin',
    startedAt: at(0),
    finishedAt: null,
    durationSeconds: 22,
    canCancel: false,
    archive: null,
    ...over,
  };
}

describe('byDay', () => {
  it('lists the last days oldest first and files each push under its local day', () => {
    const days = byDay([push('Succeeded', { startedAt: at(0) }), push('Failed', { startedAt: at(2) })], 7, NOW);
    expect(days).toHaveLength(7);
    expect(days.map((d) => d.pushes.length)).toEqual([0, 0, 0, 0, 1, 0, 1]);
    expect(days[6]!.date.getDate()).toBe(30);
  });

  it('leaves out pushes older than the range', () => {
    expect(byDay([push('Succeeded', { startedAt: at(9) })], 7, NOW).every((d) => !d.pushes.length)).toBe(true);
  });
});

describe('breakdown', () => {
  it('says how a day went, skipping outcomes that did not happen', () => {
    expect(breakdown([push('Succeeded'), push('Succeeded'), push('Completed with errors'), push('Queued')])).toBe(
      '2 succeeded · 1 with errors · 1 in progress',
    );
    expect(breakdown([])).toBe('No loads');
  });
});

describe('chartBars', () => {
  const days = byDay([push('Succeeded'), push('Succeeded'), push('Failed', { startedAt: at(1) })], 14, NOW);

  it('scales bars to the busiest day and keeps them on the baseline', () => {
    const chart = chartBars(days, 640);
    expect(chart.max).toBe(2);
    expect(chart.bars).toHaveLength(14);
    const [yesterday, today] = chart.bars.slice(-2) as [(typeof chart.bars)[0], (typeof chart.bars)[0]];
    expect(today.top).toBe(chart.top);
    expect(yesterday.top).toBe((chart.top + chart.baseline) / 2);
    expect(chart.bars[0]!.path).toBeNull(); // an empty day draws no bar
    expect(today.path).toContain(`V${chart.baseline}`);
  });

  it('labels fewer days as the chart narrows, always including today', () => {
    const wide = chartBars(days, 1200).bars.filter((b) => b.label).length;
    const narrow = chartBars(days, 320).bars.filter((b) => b.label).length;
    expect(wide).toBeGreaterThan(narrow);
    expect(chartBars(days, 320).bars.at(-1)!.label).not.toBeNull();
  });

  it('never makes a bar thinner than 4px or wider than 32px', () => {
    expect(chartBars(byDay([], 30, NOW), 120).bars[0]!.width).toBe(4);
    expect(chartBars(byDay([], 7, NOW), 2000).bars[0]!.width).toBe(32);
  });
});

describe('summary', () => {
  it('counts clean loads among the finished ones; cancelled pushes count for neither', () => {
    const s = summary(
      [
        push('Succeeded'),
        push('Succeeded'),
        push('Completed with errors', { counts: { records: 10, imported: 10, loaded: 7, errors: 3 } }),
        push('Cancelled'),
        push('In progress'),
        push('Succeeded', { startedAt: at(10) }),
      ],
      NOW,
    );
    expect(s.rate).toBe(75);
    expect(s.attention).toBe(1);
    expect(s.running).toBe(1);
    expect(s.week).toBe(5);
    expect(s.loaded).toBe(57);
    expect(s.errors).toBe(3);
  });

  it('is 0% with nothing finished', () => {
    expect(summary([], NOW).rate).toBe(0);
  });
});

describe('headline', () => {
  it('invites when nothing has been loaded', () => {
    expect(headline([])).toMatch(/^Nothing has been loaded into your pods yet/);
  });

  it('puts a load in flight first', () => {
    expect(headline([push('In progress'), push('Failed')])).toMatch(/^A load is landing right now/);
    expect(headline([push('Queued'), push('In progress')])).toMatch(/^2 loads are landing right now/);
  });

  it('celebrates a clean run and counts what needs a look', () => {
    expect(headline([push('Succeeded'), push('Succeeded')])).toBe(
      'Everything is landing cleanly: all of your last 2 loads went in without a single error.',
    );
    expect(headline([push('Succeeded'), push('Failed'), push('Succeeded')])).toBe(
      '2 of your last 3 loads went in cleanly, and one needs a look.',
    );
  });
});

describe('podHealth', () => {
  it('reads a pod from its latest load', () => {
    expect(podHealth(undefined)).toMatchObject({ label: 'Quiet', tone: 'is-quiet' });
    expect(podHealth(push('Succeeded'))).toMatchObject({ label: 'Healthy', tone: 'is-ok' });
    expect(podHealth(push('In progress', { phase: 'Import' }))).toMatchObject({
      label: 'Loading now',
      tone: 'is-live',
      note: 'Import…',
    });
    expect(podHealth(push('Failed')).note).toBe("Last load didn't reach the pod");
    expect(podHealth(push('Completed with errors'))).toMatchObject({ label: 'Needs attention', tone: 'is-warn' });
    expect(podHealth(push('Cancelled'))).toMatchObject({ label: 'Quiet', note: 'Last load was cancelled' });
  });
});

describe('team and objects', () => {
  const uploads = [
    push('Succeeded', { startedBy: 'admin', startedAt: at(0) }),
    push('Succeeded', { startedBy: 'john.doe', startedAt: at(1), businessObject: 'Organization', businessObjectId: 2 }),
    push('Completed with errors', {
      startedBy: 'admin',
      startedAt: at(2),
      counts: { records: 10, imported: 10, loaded: 4, errors: 6 },
    }),
  ];

  it('lists who loaded, in order of their latest load', () => {
    expect(team(uploads)).toEqual([
      { name: 'admin', loads: 2, records: 14, last: at(0) },
      { name: 'john.doe', loads: 1, records: 10, last: at(1) },
    ]);
  });

  it('groups by pod and business object, newest load first', () => {
    const groups = objects(uploads);
    expect(groups.map((g) => [g.businessObject, g.loads, g.loaded, g.errors])).toEqual([
      ['Worker', 2, 14, 6],
      ['Organization', 1, 10, 0],
    ]);
    expect(groups[0]!.latest.status).toBe('Succeeded');
  });
});

describe('greeting and dayHeading', () => {
  it('greets by the hour', () => {
    expect([greeting(8), greeting(12), greeting(17)]).toEqual(['Good morning', 'Good afternoon', 'Good evening']);
  });

  it('names today and yesterday, then the weekday', () => {
    expect(dayHeading(at(0), NOW)).toBe('Today');
    expect(dayHeading(at(1, 23), NOW)).toBe('Yesterday');
    expect(dayHeading(at(3), NOW)).not.toMatch(/Today|Yesterday/);
  });
});
