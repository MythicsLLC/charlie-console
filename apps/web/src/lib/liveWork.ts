/* What the console has asked Oracle to do, kept outside the page that asked.
 *
 * A push to a pod is minutes of Oracle's own time: HCM Data Loader has to
 * take the file, import it, load it and write its report. Nobody sits on the
 * business object's screen while that happens - they go and look at the rules
 * they are about to fix. The moment they do, the panel that was polling the
 * push unmounts, and with it goes every sign that anything is running at all.
 * The push carries on; the console goes quiet about it.
 *
 * So what is running is written down here, in a module rather than in a
 * component, and `LiveIsland` - mounted once in the shell - polls it and
 * draws it. Neither belongs to a route, so neither ends when one does.
 *
 * The same is true of a batch of reports (`api/reports.ts`): BI Publisher
 * takes ten to fifteen minutes per report, the worker runs them, and the pod
 * page is the last place anybody waiting on one wants to be held.
 *
 * Work the server owns is also written to localStorage, because the server
 * carries on whether this tab is open or not: a reload picks the push or the
 * batch back up instead of losing it. An in-flight call is not written down -
 * a reload ends the request that was waiting on it, and there is nothing left
 * to follow.
 *
 * Nothing in here fetches. This says what is worth watching; `LiveIsland`
 * watches it and `island.ts` decides what that looks like. */

import { useSyncExternalStore } from 'react';

/** How a call ended, for the island to report. A push has no need of one:
 *  the server's own record of it says what became of it. */
export interface Outcome {
  ok: boolean;
  /** The same sentence the toast carries: one answer, said in two places,
   *  rather than two answers. */
  message: string;
}

/** Work the server owns, which outlives the request that started it and is
 *  followed by asking after it. A push is one upload; a batch of reports is
 *  one load, asked after on the pod it runs on. Anything else - a call this
 *  console is holding a request open for - follows nothing: the fetch that
 *  is waiting on it is its own progress, and it dies with the tab. */
export type Follow = { kind: 'upload'; id: number } | { kind: 'load'; id: number; podId: number };

const isFollow = (f: unknown): f is Follow => {
  if (!f || typeof f !== 'object') return false;
  const { kind, id, podId } = f as Partial<Follow> & { podId?: unknown };
  if (typeof id !== 'number') return false;
  return kind === 'upload' || (kind === 'load' && typeof podId === 'number');
};

export interface Work {
  /** Unique and stable for as long as the work runs: `push:14`, or whatever
   *  the caller named a one-off call. Showing the same key twice replaces
   *  the entry rather than adding a second one. */
  key: string;
  /** What is being waited for: "Pushing Worker.dat", "Validating Worker". */
  title: string;
  /** The line under it: the pod, the workspace - whatever locates the work. */
  detail: string;
  /** The URL that shows this work in full, for a tap on the island. */
  where: string;
  /** When Oracle was asked, in epoch ms. */
  startedAt: number;
  /** What `LiveIsland` polls to see how this is going, or null for a call
   *  that is simply in flight. */
  follow: Follow | null;
  /** Set when it is over. The work stays here for the moment it takes the
   *  island to say so, and the island drops it once it has. */
  outcome?: Outcome;
}

const KEY = 'charlie-live-work';

/** A push written down yesterday is not news. On a reload only recent ones
 *  are picked back up; an older entry is dropped unread. */
const KEEP_MS = 6 * 60 * 60 * 1000;

/** More than a handful at once is a bug somewhere, not a busy afternoon. */
const MAX = 6;

const listeners = new Set<() => void>();

function stored(): Work[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const rows = JSON.parse(raw) as Work[];
    if (!Array.isArray(rows)) return [];
    const now = Date.now();
    return rows
      .filter(
        (w): w is Work =>
          !!w &&
          typeof w.key === 'string' &&
          isFollow(w.follow) &&
          typeof w.startedAt === 'number' &&
          now - w.startedAt < KEEP_MS,
      )
      .slice(0, MAX);
  } catch {
    /* No storage, or something else wrote nonsense under the key: start
       empty. Losing the record of a push costs the island, not the push. */
    return [];
  }
}

let works: Work[] = stored();

function keep(next: Work[]): void {
  works = next.slice(0, MAX);
  try {
    // Only what the server owns: a call in flight cannot survive the page
    // that is waiting for it, so writing one down would restore work that
    // has already stopped.
    const theirs = works.filter((w) => w.follow !== null);
    if (theirs.length) localStorage.setItem(KEY, JSON.stringify(theirs));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: the island lasts for this page view only */
  }
  listeners.forEach((notify) => notify());
}

/** Start watching a piece of work. Returns its key, for `endWork`. */
export function beginWork(work: Omit<Work, 'startedAt'> & { startedAt?: number }): string {
  const entry: Work = { startedAt: Date.now(), ...work };
  keep([...works.filter((w) => w.key !== entry.key), entry]);
  return entry.key;
}

/** Stop watching it, with nothing more said. */
export function endWork(key: string): void {
  if (works.some((w) => w.key === key)) keep(works.filter((w) => w.key !== key));
}

/** It is over, and this is what happened. The work is kept one moment longer
 *  so the island can say so: something that was worth watching for a minute
 *  is worth a sentence at the end of it, in the place that was being watched
 *  rather than only in a toast at the other end of the screen. */
export function settleWork(key: string, outcome: Outcome): void {
  if (works.some((w) => w.key === key)) keep(works.map((w) => (w.key === key ? { ...w, outcome } : w)));
}

/** Forget everything - for a sign-out, and for tests. */
export function clearWork(): void {
  keep([]);
}

export const pushKey = (uploadId: number): string => `push:${uploadId}`;

/** A batch of reports, which the pod page calls a load. */
export const batchKey = (loadId: number): string => `load:${loadId}`;

const subscribe = (notify: () => void): (() => void) => {
  listeners.add(notify);
  return () => listeners.delete(notify);
};

/* The array itself is the snapshot: `keep` replaces it rather than mutating
 * it, so React can compare the two by identity. */
const snapshot = (): Work[] => works;

export function useLiveWork(): Work[] {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** What is being watched, for callers that are not components. */
export const liveWork = (): Work[] => works;
