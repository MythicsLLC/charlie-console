/* What the customer dashboard says about a customer's pushes (from the
 * mockup's pages/dashboard.js). Pure: no DOM and no clock of its own, so
 * every sentence and every bar is unit tested. */

import { isLive, type Upload } from '../../api/uploads';
import { plural } from '../../lib/format';

export const RANGES = [7, 14, 30] as const;
export type Range = (typeof RANGES)[number];

export const CHART_H = 180;
const PAD_L = 30;
const PAD_B = 24;
const PAD_T = 12;
const DAY_MS = 86_400_000;

/** Finished one way or the other. A cancelled push never reached the pod, so
 *  it counts neither as clean nor as needing a look. */
export const finished = (list: Upload[]): Upload[] => list.filter((u) => !isLive(u) && u.status !== 'Cancelled');

export const sum = (list: Upload[], key: 'loaded' | 'errors'): number => list.reduce((n, u) => n + u.counts[key], 0);

const startOfDay = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const dayKey = (d: Date): string => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

export interface Day {
  date: Date;
  pushes: Upload[];
}

/** The last `count` days in the viewer's time, oldest first, each with its loads. */
export function byDay(uploads: Upload[], count: number, now: Date = new Date()): Day[] {
  const today = startOfDay(now);
  const days: Day[] = [];
  for (let i = count - 1; i >= 0; i--) {
    days.push({ date: new Date(today.getFullYear(), today.getMonth(), today.getDate() - i), pushes: [] });
  }
  const index = new Map(days.map((d) => [dayKey(d.date), d]));
  for (const u of uploads) index.get(dayKey(new Date(u.startedAt)))?.pushes.push(u);
  return days;
}

/** "2 succeeded · 1 with errors", or "No loads". */
export function breakdown(pushes: Upload[]): string {
  const n = (test: (u: Upload) => boolean) => pushes.filter(test).length;
  const parts: Array<[string, number]> = [
    ['succeeded', n((u) => u.status === 'Succeeded')],
    ['with errors', n((u) => u.status === 'Completed with errors')],
    ['failed', n((u) => u.status === 'Failed')],
    ['cancelled', n((u) => u.status === 'Cancelled')],
    ['in progress', n(isLive)],
  ];
  return (
    parts
      .filter(([, count]) => count)
      .map(([label, count]) => `${count} ${label}`)
      .join(' · ') || 'No loads'
  );
}

export const dayLabel = (d: Date): string => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** What a column says when hovered or focused. */
export const dayTip = (day: Day): string =>
  `${dayLabel(day.date)}: ${plural(day.pushes.length, 'load')}. ${breakdown(day.pushes)}`;

export interface Bar {
  /** The column's full-height hit area. */
  slotX: number;
  slotWidth: number;
  x: number;
  width: number;
  top: number;
  /** Rounded at the data end only, square on the baseline; null for an empty day. */
  path: string | null;
  label: string | null;
  tip: string;
}

export interface Chart {
  width: number;
  max: number;
  left: number;
  top: number;
  baseline: number;
  bars: Bar[];
}

/** The chart at the width it is shown at, so text stays its real size and a
 *  wider chart earns more day labels. */
export function chartBars(days: Day[], width: number): Chart {
  const max = Math.max(1, ...days.map((d) => d.pushes.length));
  const baseline = CHART_H - PAD_B;
  const plotH = baseline - PAD_T;
  const slot = (width - PAD_L) / days.length;
  const barW = Math.max(4, Math.min(32, slot * 0.62));
  const every = Math.max(1, Math.ceil(58 / slot)); // one label per ~58px
  const r = 4;
  const bars = days.map((day, i): Bar => {
    const x = PAD_L + i * slot + (slot - barW) / 2;
    const v = day.pushes.length;
    const top = PAD_T + plotH - (v / max) * plotH;
    return {
      slotX: PAD_L + i * slot,
      slotWidth: slot,
      x,
      width: barW,
      top,
      path: v
        ? `M${x},${baseline} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${baseline} Z`
        : null,
      label: (days.length - 1 - i) % every === 0 ? dayLabel(day.date) : null,
      tip: dayTip(day),
    };
  });
  return { width, max, left: PAD_L, top: PAD_T, baseline, bars };
}

export interface Summary {
  /** Percent of finished loads that went in cleanly. */
  rate: number;
  attention: number;
  running: number;
  /** Loads started in the last seven days. */
  week: number;
  loaded: number;
  errors: number;
}

export function summary(uploads: Upload[], now: Date = new Date()): Summary {
  const done = finished(uploads);
  const ok = done.filter((u) => u.status === 'Succeeded').length;
  return {
    rate: done.length ? Math.round((ok / done.length) * 100) : 0,
    attention: done.length - ok,
    running: uploads.filter(isLive).length,
    week: uploads.filter((u) => now.getTime() - new Date(u.startedAt).getTime() < 7 * DAY_MS).length,
    loaded: sum(uploads, 'loaded'),
    errors: sum(uploads, 'errors'),
  };
}

export function greeting(hour: number): string {
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

/** One plain sentence on how the customer's data is doing. */
export function headline(uploads: Upload[]): string {
  if (!uploads.length) {
    return "Nothing has been loaded into your pods yet. When your team pushes data, you'll see every load here as it happens.";
  }
  const running = uploads.filter(isLive).length;
  if (running) {
    return `${running === 1 ? 'A load is' : `${running} loads are`} landing right now — you can watch ${
      running === 1 ? 'it' : 'them'
    } step by step below.`;
  }
  const done = finished(uploads);
  const recent = done.slice(0, 5);
  const clean = recent.filter((u) => u.status === 'Succeeded').length;
  const attention = done.filter((u) => u.status !== 'Succeeded').length;
  if (!attention) {
    return `Everything is landing cleanly: ${clean === recent.length ? 'all' : clean} of your last ${plural(
      recent.length,
      'load',
    )} went in without a single error.`;
  }
  return `${clean} of your last ${plural(recent.length, 'load')} went in cleanly, and ${
    attention === 1 ? 'one needs' : `${attention} need`
  } a look.`;
}

export type Tone = 'is-ok' | 'is-warn' | 'is-bad' | 'is-live' | 'is-quiet';

/** Status is never colour alone (§B4): each outcome has an icon and words too. */
export function outcome(u: Upload): { icon: string; tone: Tone } {
  if (isLive(u)) return { icon: '◌', tone: 'is-live' };
  switch (u.status) {
    case 'Succeeded':
      return { icon: '✓', tone: 'is-ok' };
    case 'Completed with errors':
      return { icon: '!', tone: 'is-warn' };
    case 'Failed':
      return { icon: '✕', tone: 'is-bad' };
    default:
      return { icon: '–', tone: 'is-quiet' };
  }
}

/** "landed in", in the customer's words: <file> <this> <pod>[ <tail>]. */
export function landing(u: Upload): { verb: string; tail: string } {
  if (isLive(u)) return { verb: 'is loading into', tail: '' };
  switch (u.status) {
    case 'Succeeded':
      return { verb: 'landed in', tail: '' };
    case 'Failed':
      return { verb: "couldn't reach", tail: '' };
    case 'Cancelled':
      return { verb: 'was cancelled before reaching', tail: '' };
    default:
      return { verb: 'landed in', tail: ' with record errors' };
  }
}

/** Healthy / Needs attention / Quiet, from a pod's latest load. */
export function podHealth(last: Upload | undefined): { label: string; tone: Tone; note: string } {
  if (!last) return { label: 'Quiet', tone: 'is-quiet', note: 'No loads yet' };
  if (isLive(last)) return { label: 'Loading now', tone: 'is-live', note: `${last.phase}…` };
  if (last.status === 'Succeeded') return { label: 'Healthy', tone: 'is-ok', note: 'Last load went in cleanly' };
  if (last.status === 'Cancelled') return { label: 'Quiet', tone: 'is-quiet', note: 'Last load was cancelled' };
  return {
    label: 'Needs attention',
    tone: 'is-warn',
    note: last.status === 'Failed' ? "Last load didn't reach the pod" : 'Last load had record errors',
  };
}

export function dayHeading(iso: string, now: Date = new Date()): string {
  const day = startOfDay(new Date(iso));
  const diff = Math.round((startOfDay(now).getTime() - day.getTime()) / DAY_MS);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return day.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
}

export const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

export interface Person {
  name: string;
  loads: number;
  records: number;
  last: string;
}

/** The people loading this customer's data. `uploads` is newest first, so
 *  each person's first load seen is their latest. */
export function team(uploads: Upload[]): Person[] {
  const people = new Map<string, Person>();
  for (const u of uploads) {
    const person = people.get(u.startedBy) ?? { name: u.startedBy, loads: 0, records: 0, last: u.startedAt };
    person.loads += 1;
    person.records += u.counts.loaded;
    people.set(u.startedBy, person);
  }
  return [...people.values()];
}

export interface ObjectGroup {
  key: string;
  businessObject: string;
  podName: string;
  latest: Upload;
  loads: number;
  loaded: number;
  errors: number;
}

/** What has gone in, per business object per pod. */
export function objects(uploads: Upload[]): ObjectGroup[] {
  const groups = new Map<string, Upload[]>();
  for (const u of uploads) {
    const key = `${u.podId}|${u.businessObjectId}`;
    groups.set(key, [...(groups.get(key) ?? []), u]);
  }
  return [...groups.entries()].map(([key, list]) => ({
    key,
    businessObject: list[0]!.businessObject,
    podName: list[0]!.podName,
    latest: list[0]!,
    loads: list.length,
    loaded: sum(list, 'loaded'),
    errors: sum(list, 'errors'),
  }));
}
