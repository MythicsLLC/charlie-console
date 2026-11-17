/* The comparison the save dialog shows, and the text it writes.
 *
 * The one thing that must hold is that those two agree: whatever the card
 * draws as a hunk is exactly what accepting or rejecting that hunk does to
 * the query. Rejecting everything has to give back the rule as it stands,
 * and accepting everything the query as it was typed - anything in between
 * is the author's edit with some of it taken out, and nothing else. */

import { describe, expect, it } from 'vitest';

import { diffHunks, withDecisions } from './sqlDiff';

const BEFORE = ['SELECT line_number, "PersonNumber"', 'FROM "PersonName"', 'WHERE "PersonNumber" IS NULL'].join('\n');

const AFTER = [
  'SELECT line_number, "PersonNumber"',
  'FROM "PersonName"',
  'WHERE "PersonNumber" IS NULL',
  '   OR "LastName" IS NULL',
].join('\n');

/** A query long enough to have two edits with unchanged lines between. */
const LONG = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');

describe('what changed', () => {
  it('finds nothing in a query that did not change', () => {
    expect(diffHunks(BEFORE, BEFORE)).toEqual([]);
  });

  it('shows the line that came, with the query around it', () => {
    const [hunk, ...rest] = diffHunks(BEFORE, AFTER);

    expect(rest).toEqual([]);
    expect(hunk!.lines).toEqual([
      { type: 'ctx', text: 'SELECT line_number, "PersonNumber"' },
      { type: 'ctx', text: 'FROM "PersonName"' },
      { type: 'ctx', text: 'WHERE "PersonNumber" IS NULL' },
      { type: 'add', text: '   OR "LastName" IS NULL' },
    ]);
    // Three lines of the old text from line 1, four of the new from line 1.
    expect(hunk!.header).toBe('@@ -1,3 +1,4 @@');
  });

  it('reads a changed line as the old one taken out and the new one put in', () => {
    const changed = BEFORE.replace('IS NULL', "= ''");
    const [hunk] = diffHunks(BEFORE, changed);
    const types = hunk!.lines.map((l) => l.type);

    // The line that went, then the line that came: a reader sees what it
    // was directly above what it is.
    expect(types).toEqual(['ctx', 'ctx', 'del', 'add']);
  });

  it('keeps two edits apart, and joins two that would show the same lines', () => {
    const far = LONG.replace('line 2', 'line 2 changed').replace('line 18', 'line 18 changed');
    expect(diffHunks(LONG, far)).toHaveLength(2);

    // Four lines apart: their windows would overlap, so they are one hunk
    // rather than the same context printed twice.
    const near = LONG.replace('line 8', 'line 8 changed').replace('line 12', 'line 12 changed');
    const joined = diffHunks(LONG, near);
    expect(joined).toHaveLength(1);
    expect(joined[0]!.lines.filter((l) => l.type === 'add')).toHaveLength(2);
  });

  it('names each hunk, so a decision can be kept against it', () => {
    const far = LONG.replace('line 2', 'line 2 changed').replace('line 18', 'line 18 changed');
    expect(diffHunks(LONG, far).map((h) => h.id)).toEqual(['h1', 'h2']);
  });
});

describe('what gets saved', () => {
  it('saves the query as it was typed when nothing is rejected', () => {
    expect(withDecisions(BEFORE, AFTER, new Set())).toBe(AFTER);
  });

  it('gives back the rule as it stands when every change is rejected', () => {
    const rejected = new Set(diffHunks(BEFORE, AFTER).map((h) => h.id));
    expect(withDecisions(BEFORE, AFTER, rejected)).toBe(BEFORE);
  });

  it('keeps the edit that was accepted and drops the one that was not', () => {
    const edited = LONG.replace('line 2', 'line 2 changed').replace('line 18', 'line 18 changed');
    const kept = withDecisions(LONG, edited, new Set(['h2']));

    expect(kept).toContain('line 2 changed');
    expect(kept).not.toContain('line 18 changed');
    expect(kept.split('\n')).toHaveLength(20);
  });

  it('puts back a line the edit took out, when that is what was rejected', () => {
    const shorter = BEFORE.split('\n').slice(0, 2).join('\n');
    const hunks = diffHunks(BEFORE, shorter);

    expect(hunks[0]!.lines.some((l) => l.type === 'del')).toBe(true);
    expect(withDecisions(BEFORE, shorter, new Set(hunks.map((h) => h.id)))).toBe(BEFORE);
  });

  it('handles a query written from nothing, and one emptied out', () => {
    expect(diffHunks('', AFTER)[0]!.lines.every((l) => l.type === 'add' || l.text === '')).toBe(true);
    expect(withDecisions('', AFTER, new Set(['h1']))).toBe('');
    expect(withDecisions(AFTER, '', new Set(['h1']))).toBe(AFTER);
  });
});
