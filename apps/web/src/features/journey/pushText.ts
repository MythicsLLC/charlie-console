/* How a push reads in a line: its duration, its result, its steps, and
 * whether it is still worth watching. */

import type { ToolStep } from '@ashutoshswamy/smoui';

import { isLive, type Upload, type UploadStep } from '../../api/uploads';

export function duration(seconds: number | null): string {
  if (seconds == null) return '—';
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const m = Math.floor(seconds / 60);
  return `${m} min ${Math.round(seconds - m * 60)} s`;
}

/** "48 loaded · 3 in error", or where it stopped. */
export function resultLine(upload: Upload): string {
  if (upload.status === 'Failed' || upload.status === 'Cancelled') return `Stopped at ${upload.phase}`;
  if (isLive(upload)) return `${upload.phase}…`;
  const c = upload.counts;
  const errors = c.errors ? ` · ${c.errors} in error` : '';
  // An import-only push loaded nothing and was never asked to. "0 loaded"
  // reads as a load that ran and did nothing, which is a different thing
  // from a file sitting in the pod waiting to be loaded.
  if (upload.fileAction === 'IMPORT_ONLY' && !c.loaded) return `${c.imported} imported, not loaded${errors}`;
  return `${c.loaded} loaded${errors}`;
}

/** Whose machine each step runs on. The .dat is built here; everything after
 *  it happens inside the customer's pod, which is the difference somebody
 *  reading a stalled push wants first. */
export const SIDE: Record<UploadStep['key'], string> = {
  build: 'Mythics',
  ucm: 'Instance',
  submit: 'Instance',
  import: 'Instance',
  load: 'Instance',
  report: 'Instance',
};

/* The running account of a push - the meters and the step list - is worth
 * the room it takes while the push is moving. After it lands it is a
 * photograph of something that finished: green ticks and a clock from
 * yesterday evening, sitting above the file waiting to go, making a
 * workspace where nothing is happening read as a workspace that is busy.
 *
 * Except when it landed badly. A push that failed, was cancelled, or loaded
 * records Oracle refused has not been read yet, and taking it off the screen
 * would leave nothing at all saying the last one went wrong. Every status a
 * live push has is one of those, so the question is only ever whether this
 * push succeeded. */
export const worthWatching = (upload: Upload): boolean => upload.status !== 'Succeeded';

/** Every step through. A push with one still running, one that failed and
 *  one that was skipped all have something left to happen to them, or a
 *  reason they never will; this is the push that has neither - the one whose
 *  files are now the whole of what is left of it. */
export const allStepsDone = (steps: UploadStep[]): boolean =>
  steps.length > 0 && steps.every((step) => step.state === 'done');

/** The clock beside a step, once there is one to show. */
export const stepTime = (iso: string | null): string => (iso ? new Date(iso).toLocaleTimeString() : '');

/** The steps as a tool-call list, with the index of the one in hand. */
export interface ToolLine {
  steps: ToolStep[];
  active: number;
}

/* The push's steps for smoui's `ToolSteps`, which knows three states: done,
 * the one running, and the ones not reached. A push knows five - it can fail
 * at a step, and it can skip one - and the two it has over the component are
 * exactly the two somebody is reading the list to find out about.
 *
 * So this returns the line only when those three states are the whole truth:
 * a run of finished steps, at most one running, and nothing but waiting after
 * it. Anything else - a failure, a skip, a push whose first step has not
 * started - is null, and the panel draws its own list, which has a mark for
 * each of the five and is the denser read somebody wants when a push went
 * wrong anyway.
 *
 * `active` is where the spinner goes, so a push with every step done puts it
 * past the end: the component's own way of saying there is nothing running. */
export function toolLine(steps: UploadStep[]): ToolLine | null {
  if (!steps.length) return null;
  const at = steps.findIndex((step) => step.state !== 'done');
  if (at > -1) {
    if (steps[at]!.state !== 'running') return null;
    if (steps.slice(at + 1).some((step) => step.state !== 'waiting')) return null;
  }
  return {
    active: at === -1 ? steps.length : at,
    steps: steps.map((step) => ({
      label: step.label,
      // One dim line where the panel's own list has three columns. The
      // component draws it only once the step has been reached, which is
      // when there is anything in it to read.
      detail: [SIDE[step.key], step.detail, stepTime(step.finishedAt)].filter(Boolean).join(' · '),
    })),
  };
}
