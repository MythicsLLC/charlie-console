/* `declaring`: what "Declare them" opens the bind-variables dialog on. The
 * names are already in the query, so they arrive written; what is tested
 * here is that nothing the author already typed is disturbed on the way. */

import { describe, expect, it } from 'vitest';

import type { RuleBind } from '../../api/core';
import { declaring, MAX_BINDS, undeclared } from './bindText';

const bind = (over: Partial<RuleBind> = {}): RuleBind => ({
  name: '',
  description: '',
  kind: 'text',
  value: '',
  ...over,
});

describe('declaring the names the SQL already writes', () => {
  it('adds a row for each, spelt as the query spells it', () => {
    const sql = 'SELECT 1 FROM staging WHERE action IN ({HireCodes}) AND age > {MinAge}';
    const made = declaring([], undeclared(sql, []));
    expect(made.map((b) => b.name)).toEqual(['HireCodes', 'MinAge']);
    // What only the author knows is left for the author.
    expect(made.every((b) => !b.description && !b.value && b.kind === 'text')).toBe(true);
  });

  it('keeps the rows already there exactly as they are', () => {
    const held = bind({ name: 'Grade', description: 'Lowest grade', kind: 'number', value: '3' });
    const made = declaring([held], ['MinAge']);
    expect(made[0]).toEqual(held);
    expect(made.map((b) => b.name)).toEqual(['Grade', 'MinAge']);
  });

  it('fills an empty row before adding another', () => {
    // The row the `{` menu leaves waiting: nothing in any box.
    const made = declaring([bind()], ['MinAge', 'HireCodes']);
    expect(made.map((b) => b.name)).toEqual(['MinAge', 'HireCodes']);
  });

  it('does not fill a row somebody has started', () => {
    const started = bind({ description: 'Something half-thought' });
    const made = declaring([started], ['MinAge']);
    expect(made).toEqual([started, bind({ name: 'MinAge' })]);
  });

  it('adds a name once, whatever case the query wrote it in', () => {
    // The server reads names without case, so these are one variable.
    expect(declaring([], ['Hire', 'hire', 'HIRE']).map((b) => b.name)).toEqual(['Hire']);
    expect(declaring([bind({ name: 'hire' })], ['Hire'])).toHaveLength(1);
  });

  it('stops at what the server will hold', () => {
    const full = Array.from({ length: MAX_BINDS - 1 }, (_, i) => bind({ name: `B${i}` }));
    expect(declaring(full, ['One', 'Two'])).toHaveLength(MAX_BINDS);
  });

  it('leaves the list alone when there is nothing to declare', () => {
    const held = [bind({ name: 'Grade' })];
    expect(declaring(held, [])).toEqual(held);
  });
});
