/* Undo and redo for the SQL box, which a browser cannot do for it.
 *
 * A browser keeps its own undo list for a contenteditable, and throws it away
 * the moment script writes into the box. The SQL box writes into itself all
 * the time: every chip is put in by script, so is every newline (a browser's
 * Enter starts a block, which is a shape this box does not hold), so is a
 * paste, Format, a name taken from the list and a variable becoming a chip.
 * After any one of them Ctrl+Z did nothing at all, or undid half of something
 * the person never typed. So the box keeps its own list, and this is it.
 *
 * Pure, so what an undo goes back to can be read without a box to type in.
 *
 * What counts as one step is what a person would call one:
 *
 *   - a run of typing, until a pause, a space or a change of direction - a
 *     word typed is a step, a word deleted is another, the way every editor
 *     anybody uses already does it;
 *   - anything the box did itself - a chip, a newline, a paste, a name from
 *     the list - on its own;
 *   - anything that arrived from outside the box, run together while it is
 *     still arriving: Format writes its answer in a few words at a time
 *     (`lib/useReveal.ts`), and undoing that should put back the query as it
 *     was before Format, not the query with half its words written in.
 */

/** The box at one moment: what it held, and where the caret stood. */
export interface Snapshot {
  text: string;
  caret: number;
}

/** What caused a change, which is what decides whether it joins the last. */
export type Cause = 'type' | 'act' | 'outside';

export interface History {
  past: Snapshot[];
  now: Snapshot;
  future: Snapshot[];
  /** The last change recorded, for deciding whether the next one joins it. */
  last: { cause: Cause; time: number; grew: boolean } | null;
}

/** How far back the list goes. A rule's query is a page, not a novel. */
export const LIMIT = 200;
/** A pause in typing this long ends the step. */
export const TYPING_GAP_MS = 1000;
/** Changes from outside closer together than this are one arrival. */
export const ARRIVAL_GAP_MS = 400;

export const begin = (text: string, caret = text.length): History => ({
  past: [],
  now: { text, caret },
  future: [],
  last: null,
});

/** Whether this change belongs to the step before it rather than starting
 *  its own. */
function joins(h: History, next: Snapshot, cause: Cause, time: number): boolean {
  const last = h.last;
  if (!last || last.cause !== cause || cause === 'act') return false;
  if (cause === 'outside') return time - last.time < ARRIVAL_GAP_MS;
  if (time - last.time >= TYPING_GAP_MS) return false;
  const grew = next.text.length > h.now.text.length;
  if (grew !== last.grew) return false;
  if (!grew) return true;
  // A space or a newline typed straight after a word closes that word: it
  // starts the next step, so undo takes back one word at a time.
  const typed = next.text[next.caret - 1] ?? '';
  const before = next.text[next.caret - 2] ?? '';
  return !(/\s/.test(typed) && before !== '' && !/\s/.test(before));
}

/** The box has changed. Nothing is recorded when only the caret moved: that
 *  is where the next undo will put the caret back to, and nothing more. */
export function record(h: History, next: Snapshot, cause: Cause, time: number): History {
  if (next.text === h.now.text) return { ...h, now: next };
  const grew = next.text.length > h.now.text.length;
  if (joins(h, next, cause, time)) {
    return { ...h, now: next, future: [], last: { cause, time, grew } };
  }
  const past = [...h.past, h.now];
  return {
    past: past.length > LIMIT ? past.slice(past.length - LIMIT) : past,
    now: next,
    future: [],
    last: { cause, time, grew },
  };
}

/** One step back, or null when there is nothing before this. */
export function undo(h: History): History | null {
  const back = h.past[h.past.length - 1];
  if (!back) return null;
  return { past: h.past.slice(0, -1), now: back, future: [h.now, ...h.future], last: null };
}

/** One step forward again, or null when nothing has been undone. */
export function redo(h: History): History | null {
  const [ahead, ...rest] = h.future;
  if (!ahead) return null;
  return { past: [...h.past, h.now], now: ahead, future: rest, last: null };
}

/** Whether a key press is the undo or redo shortcut, on either platform:
 *  Ctrl+Z or ⌘Z back, Ctrl+Shift+Z, ⌘⇧Z or Ctrl+Y forward. */
export function historyKey(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): 'undo' | 'redo' | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && !event.shiftKey) return 'redo';
  return null;
}
