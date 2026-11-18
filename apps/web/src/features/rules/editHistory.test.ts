/* The SQL box's own undo list: what one step is, and what undo goes back to. */

import { describe, expect, it } from 'vitest';

import {
  ARRIVAL_GAP_MS,
  begin,
  historyKey,
  LIMIT,
  record,
  redo,
  TYPING_GAP_MS,
  undo,
  type Cause,
  type History,
} from './editHistory';

/** Type `text` one character at a time from the end, `gap` ms apart. */
function typed(h: History, text: string, start = 0, gap = 50): History {
  let at = h;
  let time = start;
  for (const ch of text) {
    const next = at.now.text + ch;
    at = record(at, { text: next, caret: next.length }, 'type', time);
    time += gap;
  }
  return at;
}

const step = (h: History, text: string, cause: Cause, time: number) =>
  record(h, { text, caret: text.length }, cause, time);

describe('one step is what a person would call one', () => {
  it('takes back a word typed, not a character', () => {
    const h = typed(begin(''), 'SELECT');
    expect(undo(h)?.now.text).toBe('');
  });

  it('takes back one word at a time', () => {
    const h = typed(begin(''), 'SELECT line_number');
    const once = undo(h)!;
    expect(once.now.text).toBe('SELECT');
    expect(undo(once)?.now.text).toBe('');
  });

  it('ends a step at a pause in the typing', () => {
    let h = typed(begin(''), 'SEL', 0);
    h = typed(h, 'ECT', 5000);
    expect(undo(h)?.now.text).toBe('SEL');
  });

  it('keeps deleting apart from typing', () => {
    let h = typed(begin(''), 'abc');
    h = record(h, { text: 'ab', caret: 2 }, 'type', 200);
    h = record(h, { text: 'a', caret: 1 }, 'type', 250);
    expect(undo(h)?.now.text).toBe('abc');
  });

  it('keeps a chip, a newline or a paste a step of its own', () => {
    let h = typed(begin(''), 'FROM ');
    h = step(h, 'FROM {component}', 'act', 300);
    h = step(h, 'FROM {component}\n', 'act', 310);
    expect(undo(h)?.now.text).toBe('FROM {component}');
    expect(undo(undo(h)!)?.now.text).toBe('FROM ');
  });

  it('runs together a block arriving a few words at a time', () => {
    // Format's answer, written in by `useReveal`: one step, so undo puts back
    // the query as it was before Format and not half of the new one.
    let h = begin('select 1');
    h = step(h, 'SELECT', 'outside', 0);
    h = step(h, 'SELECT\n  1', 'outside', 28);
    h = step(h, 'SELECT\n  1\n', 'outside', 56);
    expect(undo(h)?.now.text).toBe('select 1');
    expect(undo(h)?.past).toHaveLength(0);
  });

  it('keeps two separate arrivals separate', () => {
    let h = begin('a');
    h = step(h, 'b', 'outside', 0);
    h = step(h, 'c', 'outside', ARRIVAL_GAP_MS + 1);
    expect(undo(h)?.now.text).toBe('b');
  });

  it('does not run typing into what arrived from outside', () => {
    let h = step(begin(''), 'SELECT 1', 'outside', 0);
    h = record(h, { text: 'SELECT 12', caret: 9 }, 'type', 10);
    expect(undo(h)?.now.text).toBe('SELECT 1');
  });
});

describe('undo and redo', () => {
  it('puts the caret back where it stood', () => {
    let h = begin('ab', 2);
    h = record(h, { text: 'ab', caret: 0 }, 'type', 0); // a click to the front
    h = record(h, { text: 'xab', caret: 1 }, 'type', TYPING_GAP_MS * 2);
    expect(undo(h)?.now).toEqual({ text: 'ab', caret: 0 });
  });

  it('redoes what was undone, until something new is done', () => {
    let h = typed(begin(''), 'SELECT');
    h = undo(h)!;
    expect(redo(h)?.now.text).toBe('SELECT');
    h = step(h, 'X', 'act', 9999);
    expect(redo(h)).toBeNull();
  });

  it('has nothing to undo at the start, and nothing to redo at the end', () => {
    expect(undo(begin('x'))).toBeNull();
    expect(redo(begin('x'))).toBeNull();
  });

  it('records nothing when only the caret moved', () => {
    const h = record(begin('abc', 3), { text: 'abc', caret: 1 }, 'type', 0);
    expect(h.past).toHaveLength(0);
    expect(h.now.caret).toBe(1);
  });

  it('forgets the oldest past the limit', () => {
    let h = begin('');
    for (let i = 0; i < LIMIT + 10; i++) h = step(h, `v${i}`, 'act', i);
    expect(h.past).toHaveLength(LIMIT);
  });
});

describe('the keys', () => {
  const key = (k: string, mods: Partial<{ ctrl: boolean; meta: boolean; shift: boolean; alt: boolean }> = {}) =>
    historyKey({
      key: k,
      ctrlKey: !!mods.ctrl,
      metaKey: !!mods.meta,
      shiftKey: !!mods.shift,
      altKey: !!mods.alt,
    });

  it('reads undo and redo on Windows and on a Mac', () => {
    expect(key('z', { ctrl: true })).toBe('undo');
    expect(key('z', { meta: true })).toBe('undo');
    expect(key('Z', { ctrl: true, shift: true })).toBe('redo');
    expect(key('z', { meta: true, shift: true })).toBe('redo');
    expect(key('y', { ctrl: true })).toBe('redo');
  });

  it('leaves every other key alone', () => {
    expect(key('z')).toBeNull();
    expect(key('z', { ctrl: true, alt: true })).toBeNull();
    expect(key('a', { ctrl: true })).toBeNull();
  });
});
