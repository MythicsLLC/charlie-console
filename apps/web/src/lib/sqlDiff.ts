/* What changed in a rule's query, hunk by hunk.
 *
 * Saving an edit to an approved rule is the one act in the library that
 * cannot be undone by hand: the rule goes back to draft, and whoever
 * approved it has to read it again. The dialog that confirms it therefore
 * has to show what is actually being changed - not "the SQL has changed",
 * which is what the box already said, but the lines.
 *
 * Hunk by hunk rather than whole-file because an edit is rarely one thing.
 * A query gets a new condition and a stray line of debugging at the same
 * time, and the person saving should be able to keep the first and drop the
 * second without going back to the box and finding the line again.
 *
 * Both functions here are pure and read the same script of the same two
 * texts, so what the dialog shows and what the save writes can never be two
 * different readings of the same edit. */

/** One line of the comparison: in the new text, in the old, or in both. */
export interface DiffLine {
  type: 'add' | 'del' | 'ctx';
  text: string;
}

/** A run of changed lines with a little of the query around it, named the
 *  way a unified diff names it: `@@ -12,6 +12,9 @@`. */
export interface DiffHunk {
  id: string;
  header?: string;
  lines: DiffLine[];
}

/** How many unchanged lines to show on each side of a change. Three is
 *  what `diff -u` shows and what every reviewer has read for forty years. */
const CONTEXT = 3;

const lines = (text: string): string[] => text.split('\n');

/* The longest common subsequence, walked back into a line-by-line script.
 *
 * O(n·m) in time and space, which for a rule's query - tens of lines, and
 * the server refuses one long enough to matter - is nothing. A real file
 * diff would want Myers; this is not one, and the simple table is the
 * version that can be read and trusted at a glance. */
function script(before: string[], after: string[]): DiffLine[] {
  const n = before.length;
  const m = after.length;
  const common: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      common[i]![j] =
        before[i] === after[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (before[i] === after[j]) {
      out.push({ type: 'ctx', text: before[i]! });
      i++;
      j++;
    } else if (common[i + 1]![j]! >= common[i]![j + 1]!) {
      // A line that went. Taken before the line that came, so a changed
      // line reads as the old one struck out and the new one under it.
      out.push({ type: 'del', text: before[i]! });
      i++;
    } else {
      out.push({ type: 'add', text: after[j]! });
      j++;
    }
  }
  while (i < n) out.push({ type: 'del', text: before[i++]! });
  while (j < m) out.push({ type: 'add', text: after[j++]! });
  return out;
}

/** Where each hunk starts and stops in the script, by index. Changes closer
 *  together than twice the context are one hunk: two windows that would
 *  overlap, printed separately, show the same lines twice. */
function spans(steps: DiffLine[]): Array<[number, number]> {
  const changed = steps.flatMap((step, at) => (step.type === 'ctx' ? [] : [at]));
  const out: Array<[number, number]> = [];
  for (const at of changed) {
    const last = out[out.length - 1];
    if (last && at - last[1] <= CONTEXT * 2) last[1] = at;
    else out.push([at, at]);
  }
  return out.map(([from, to]) => [Math.max(0, from - CONTEXT), Math.min(steps.length - 1, to + CONTEXT)]);
}

/** The line numbers a unified header counts: where the hunk starts in each
 *  text, and how many lines of each it covers. */
function header(steps: DiffLine[], from: number, to: number): string {
  let oldAt = 1;
  let newAt = 1;
  for (let k = 0; k < from; k++) {
    if (steps[k]!.type !== 'add') oldAt++;
    if (steps[k]!.type !== 'del') newAt++;
  }
  let oldLen = 0;
  let newLen = 0;
  for (let k = from; k <= to; k++) {
    if (steps[k]!.type !== 'add') oldLen++;
    if (steps[k]!.type !== 'del') newLen++;
  }
  return `@@ -${oldAt},${oldLen} +${newAt},${newLen} @@`;
}

/** What changed, ready for the card. Nothing changed is no hunks at all,
 *  which is the dialog's cue that there is nothing to confirm. */
export function diffHunks(before: string, after: string): DiffHunk[] {
  if (before === after) return [];
  const steps = script(lines(before), lines(after));
  return spans(steps).map(([from, to], at) => ({
    id: `h${at + 1}`,
    header: header(steps, from, to),
    lines: steps.slice(from, to + 1),
  }));
}

/** The text as it would be saved with these decisions: a hunk that was
 *  rejected keeps the lines it had, and every other hunk - accepted, or not
 *  answered at all - goes in as it was typed.
 *
 *  Undecided counts as accepted because the query in the box is the one the
 *  author wrote: this dialog is confirming a save, not collecting consent
 *  for each line. Rejecting is the opt-out, and it is the one that has to
 *  be deliberate. */
export function withDecisions(before: string, after: string, rejected: ReadonlySet<string>): string {
  if (before === after || rejected.size === 0) return after;
  const steps = script(lines(before), lines(after));
  const out: string[] = [];
  const ranges = spans(steps).map(([from, to], at) => ({ from, to, id: `h${at + 1}` }));
  const undo = (at: number): boolean => ranges.some((r) => at >= r.from && at <= r.to && rejected.has(r.id));
  steps.forEach((step, at) => {
    if (step.type === 'ctx') out.push(step.text);
    else if (step.type === 'del') {
      if (undo(at)) out.push(step.text);
    } else if (!undo(at)) out.push(step.text);
  });
  return out.join('\n');
}
