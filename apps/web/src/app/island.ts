/* The island: one pill, at the bottom of every page, for work Oracle is
 * still doing (`liveWork.ts` says what that is).
 *
 * Three kinds of thing end up here. A push, which Oracle carries out over
 * minutes; a batch of reports, which the worker runs on a pod and which can
 * take a quarter of an hour each; and any call slow enough that the page
 * which started it is not where the person wants to spend the wait. The
 * first two outlive the tab that asked for them and are followed by asking
 * the server; the third lives as long as its request does.
 *
 * Why one pill and not one each: these are all things somebody starts and
 * then waits on, so two at once is already unusual and three is a mistake
 * somewhere. A stack of pills for a case that barely happens would cost the
 * page more than it gives, so the island shows the work that has been
 * running longest and counts the rest.
 *
 * What it will not do is guess. A pushed file crosses four of Oracle's own
 * steps before a record is loaded, and only two of them count anything: the
 * bar is drawn from Oracle's own counts while the import or the load is
 * running, and the rest of the time the island shows the step it is on and
 * how long it has been there. A batch of reports is counted the one way it
 * can be - reports finished out of reports asked for - because BI Publisher
 * says nothing at all while one of them runs. A bar that moved by itself
 * would be a reassurance this console has no way to earn
 * (`lib/useElapsed.ts`).
 *
 * `islandFor` is pure and tested; the rest of this drives dynaura, which is
 * imperative and global by design - exactly what outliving a route needs. */

import { dynaura, type DismissReason, type ToastOptions } from 'dynaura';

import { type Load } from '../api/reports';
import { isLive, type Upload } from '../api/uploads';
import { resultLine } from '../features/journey/pushText';
import { plural } from '../lib/format';
import { endWork, type Outcome, type Work } from '../lib/liveWork';

/** One island, so one id: a push that ends morphs the pill it was already
 *  in rather than opening a second one beside it. */
const ID = 'oracle-work';

export type IslandType = 'live' | 'success' | 'warning' | 'error' | 'info';

/** How long an outcome stays once the work is over. A failure has to be read,
 *  and is worth more of the screen than a success that says a number. */
const HELD: Record<IslandType, number> = {
  live: 0,
  success: 6000,
  warning: 10000,
  error: 12000,
  info: 6000,
};

export interface IslandState {
  /** `live` while Oracle has it; the outcome once it is over. */
  type: IslandType;
  title: string;
  detail: string;
  /** 0..1, and only where Oracle has counted something out of a total. */
  progress: number | null;
  /** Where a tap on the island goes. */
  where: string;
  /** What counts as a change: a swipe silences the island until this moves,
   *  so dismissing it dismisses the state and not the push. */
  signature: string;
  /** The work this is the end of, which stops being watched once it is said.
   *  Null while the work is still running. */
  done: string | null;
}

/** A piece of work with whatever the server last said about it. */
export type Watched = Work & { upload?: Upload; load?: Load };

const verb = (u: Upload): string => (u.fileAction === 'IMPORT_ONLY' ? 'Importing' : 'Pushing');

/** The share of the records Oracle has got through - but only while a step
 *  that counts records is the one running. An import reports what it has
 *  imported and a load what it has loaded; building the file, the upload to
 *  UCM, the data set submission and the error report count nothing, and
 *  there is no honest fraction to draw for them. */
export function pushProgress(upload: Upload): number | null {
  const { records, imported, loaded } = upload.counts;
  if (!records) return null;
  const running = upload.steps.find((s) => s.state === 'running')?.key;
  const done = running === 'import' ? imported : running === 'load' ? loaded : null;
  return done === null ? null : Math.min(1, Math.max(0, done / records));
}

/** The step Oracle is on, named as the push panel names it. */
const stepNow = (upload: Upload): string => upload.steps.find((s) => s.state === 'running')?.label ?? upload.phase;

function livePush(work: Watched, upload: Upload): IslandState {
  const step = stepNow(upload);
  return {
    type: 'live',
    title: `${verb(upload)} ${upload.fileName}`,
    detail: `${upload.podName} · ${step}`,
    progress: pushProgress(upload),
    where: work.where,
    // The counts are deliberately not in here: they move every two seconds
    // and they are already on the bar. The pill is redrawn when the step
    // changes, and between steps only the bar moves.
    signature: `${work.key}:${upload.status}:${step}`,
    done: null,
  };
}

function finishedPush(work: Watched, upload: Upload): IslandState {
  const importOnly = upload.fileAction === 'IMPORT_ONLY';
  const at = `${upload.podName} · `;
  const outcome =
    upload.status === 'Succeeded'
      ? {
          type: 'success' as const,
          title: `${importOnly ? 'Imported' : 'Loaded'} ${upload.fileName}`,
          detail: at + resultLine(upload),
        }
      : upload.status === 'Completed with errors'
        ? {
            type: 'warning' as const,
            title: `${upload.fileName}: Oracle reported errors`,
            detail: at + resultLine(upload),
          }
        : upload.status === 'Cancelled'
          ? {
              type: 'info' as const,
              title: `Push cancelled: ${upload.fileName}`,
              detail: at + resultLine(upload),
            }
          : {
              type: 'error' as const,
              // The server's own sentence names the step and the reason; the
              // phase on its own only says where it stopped.
              title: `Could not push ${upload.fileName}`,
              detail: at + (upload.error || resultLine(upload)),
            };
  return {
    ...outcome,
    progress: null,
    where: work.where,
    signature: `${work.key}:${upload.status}`,
    done: work.key,
  };
}

/** A batch of reports, counted the only way it can be.
 *
 *  BI Publisher reports nothing while a report runs, so a batch of one has
 *  nothing to draw and gets the island's clock instead - which is the same
 *  reading the pod's own panel takes of it. A batch of several is counted by
 *  the reports that have finished, because the worker finishes them one at a
 *  time and "two of nine" is a fact. */
function liveBatch(work: Watched, load: Load): IslandState {
  const current = load.items.find((i) => i.status === 'Running')?.reportName ?? '';
  const counted = load.total > 1;
  const doing = current || (load.status === 'Queued' ? 'Queued for the worker' : work.detail);
  return {
    type: 'live',
    title: work.title,
    detail: counted ? `${load.done} of ${plural(load.total, 'report')} · ${doing}` : doing,
    progress: counted ? load.done / load.total : null,
    where: work.where,
    signature: `${work.key}:${load.status}:${load.done}:${current}`,
    done: null,
  };
}

/** How the batch went. One report - a try, or one tile's Load - is named,
 *  because it is the thing that was asked for; several are the pod's
 *  reference data, which is a set of tables and not a list of reports to
 *  read out on a pill. */
function finishedBatch(work: Watched, load: Load): IslandState {
  const one = load.total === 1;
  const what = one ? (load.items[0]?.reportName ?? 'the report') : 'Reference data';
  const rows = plural(one ? (load.preview?.total ?? load.rows) : load.rows, 'row');
  // Several reports: the batch counts them. One: it is named above, and the
  // count would only repeat the name.
  const lost = load.items.filter((i) => i.status === 'Failed').length;
  const at = work.detail;
  const outcome =
    load.status === 'Succeeded'
      ? {
          type: 'success' as const,
          title: one ? `${what}: ${rows}` : `Loaded ${plural(load.total, 'report')} from ${at}`,
          detail: one ? at : rows,
        }
      : load.status === 'Completed with errors'
        ? {
            type: 'warning' as const,
            title: `${plural(lost, 'report')} did not arrive from ${at}`,
            detail: `${rows} loaded by the rest`,
          }
        : load.status === 'Cancelled'
          ? { type: 'info' as const, title: `Stopped: ${what}`, detail: `${rows} loaded first · ${at}` }
          : {
              type: 'error' as const,
              title: one ? `Could not run ${what}` : `Could not load reference data from ${at}`,
              // The batch's own reason, or the first report that gave one:
              // a batch fails because something in it did.
              detail: load.error || load.items.find((i) => i.error)?.error || at,
            };
  return {
    ...outcome,
    progress: null,
    where: work.where,
    signature: `${work.key}:${load.status}`,
    done: work.key,
  };
}

/** How a call went, in the island the call was already being watched in.
 *
 *  Success is the sentence itself, under a tick and nothing else: "Transformed
 *  6 rows" needs no second line explaining that a transform was running. A
 *  failure keeps the name of what was being done, because the server's message
 *  on its own does not always say what it was answering. */
function settledCall(work: Watched, outcome: Outcome): IslandState {
  return {
    type: outcome.ok ? 'success' : 'error',
    title: outcome.ok ? outcome.message : work.title,
    detail: outcome.ok ? '' : outcome.message,
    progress: null,
    where: work.where,
    signature: `${work.key}:${outcome.ok ? 'ok' : 'failed'}`,
    done: work.key,
  };
}

/** A call that is simply in flight: what the caller said it was waiting for.
 *  It has no steps and no counts, so the island carries its own clock. */
function liveCall(work: Watched): IslandState {
  return {
    type: 'live',
    title: work.title,
    detail: work.detail,
    progress: null,
    where: work.where,
    signature: work.key,
    done: null,
  };
}

const earliest = (a: Watched, b: Watched): number => a.startedAt - b.startedAt;

/** What the island should show for this set of work, or null for none.
 *
 *  A push that is over is reported before anything still running: the end of
 *  a load is the thing somebody is waiting to hear, and holding it behind a
 *  second push would mean never saying it. */
export function islandFor(watched: Watched[]): IslandState | null {
  const over = watched.filter((w) => w.outcome || (w.upload && !isLive(w.upload)) || w.load?.finished).sort(earliest);
  const ended = over[0];
  if (ended?.outcome) return settledCall(ended, ended.outcome);
  if (ended?.upload) return finishedPush(ended, ended.upload);
  if (ended?.load) return finishedBatch(ended, ended.load);

  const running = [...watched].sort(earliest);
  const first = running[0];
  if (!first) return null;
  const state = first.upload
    ? livePush(first, first.upload)
    : first.load
      ? liveBatch(first, first.load)
      : liveCall(first);
  if (running.length === 1) return state;
  // More than one at once: the one that has been running longest is named
  // and the others are counted. A tap goes to the one it names.
  const rest = running.length - 1;
  return {
    ...state,
    detail: `${state.detail} · and ${rest} more`,
    signature: `${state.signature}+${rest}`,
  };
}

/* ------------------------------------------------------------- the driver */

/** What the island is showing, so an unchanged state is not re-asserted. */
let shown: IslandState | null = null;
/** The signature the person swiped away: silent until the state moves on. */
let silenced: string | null = null;
/** An outcome holds the island until this passes, and nothing may take the
 *  island off it: a load that has finished is the point of the island. */
let holdUntil = 0;
let holdTimer: ReturnType<typeof setTimeout> | undefined;
/** The last thing `syncIsland` was told, so it can come back to it when the
 *  hold is over without being called again. */
let watching: Watched[] = [];

/** Where the island goes when it is tapped. A module variable rather than a
 *  closure, so what is handed to dynaura keeps its identity: dynaura
 *  compares the toast it is showing with the new one key by key, and a fresh
 *  function each time would cost the smooth in-place progress update. */
let target = '';
let route: (where: string) => void = () => {};

/** The shell hands the island the router, once. */
export function setIslandRoute(navigate: (where: string) => void): void {
  route = navigate;
}

const open = (): void => {
  if (target) route(target);
};

const VIEW = { title: 'Open', onClick: open };

const onDismiss = (reason: DismissReason): void => {
  // Swiped, Escape, or opened: the person has dealt with it, so stay off
  // until the work's state actually changes. Dismissal by the clock
  // ("timeout") or by our own next island ("api") silences nothing.
  if (reason !== 'timeout' && reason !== 'api') silenced = shown?.signature ?? null;
};

/** The page the person is on, which decides whether Open is worth offering.
 *  Read off the browser rather than the router: this is not a component. */
const here = (): string => `${location.pathname}${location.search}${location.hash}`;

const payload = (state: IslandState): ToastOptions => ({
  id: ID,
  title: state.title,
  // Undefined and not empty: a pill with nothing under its title collapses
  // to the title, where an empty description leaves a blank line below it.
  description: state.detail || undefined,
  // Explicit rather than omitted: undefined is how dynaura is told to take
  // the bar away again, where leaving the key out would keep the last one.
  progress: state.progress ?? undefined,
  duration: state.type === 'live' ? null : HELD[state.type],
  // Open goes somewhere else by definition. Offering it for the page already
  // on screen - which is where a validation that has just finished was
  // started - is a button that does nothing.
  button: state.where && state.where !== here() ? VIEW : undefined,
  onClick: open,
  onDismiss,
});

/** Put the island where this work says it should be. Safe to call as often
 *  as the poll ticks: an unchanged state is left alone, and a change of
 *  counts alone moves the bar without redrawing the pill. */
export function syncIsland(watched: Watched[], now: number = Date.now()): void {
  watching = watched;
  clearTimeout(holdTimer);

  if (now < holdUntil) {
    // Something finished and is being read. Come back to this afterwards,
    // with whatever is true by then - which is why the work is kept here.
    //
    // Before anything else, including the case of nothing left to show: the
    // work a finished push was is dropped the moment its outcome is said, so
    // the very next tick usually has nothing in it. Taking the island down
    // then would mean a load that took four minutes reported its result for
    // about two seconds.
    holdTimer = setTimeout(() => syncIsland(watching), holdUntil - now);
    return;
  }

  const next = islandFor(watched);

  if (!next) {
    if (shown) dynaura.dismiss(ID);
    shown = null;
    silenced = null;
    return;
  }

  if (next.signature === silenced) {
    // Dismissed by hand, and nothing has changed since. The work is still
    // watched; the island stays off.
    if (next.done) endWork(next.done);
    return;
  }
  silenced = null;

  const fresh = shown === null || shown.signature !== next.signature;
  if (fresh || shown?.progress !== next.progress) {
    target = next.where;
    if (next.type === 'live') dynaura.live(payload(next));
    else dynaura[next.type](payload(next));
  }
  shown = next;

  // Said once, and so no longer waited on: the island keeps it on screen for
  // its few seconds under its own clock. `fresh` is what stops a second pass
  // over the same finished push from starting those seconds again.
  if (next.done && fresh) {
    holdUntil = now + HELD[next.type];
    endWork(next.done);
  }
}

/** For tests: forget what the island is holding. */
export function resetIsland(): void {
  clearTimeout(holdTimer);
  shown = null;
  silenced = null;
  holdUntil = 0;
  watching = [];
  target = '';
}
