/* The brief handed to an assistant this console is not talking to.
 *
 * The schema half is the server's and is not second-guessed here. What is
 * checked is the half the server cannot write: the values this rule compares
 * against are declared in the editor, and a model that is not told about
 * them writes one customer's word into the logic instead of the name that
 * stands for it.
 */

import { describe, expect, it } from 'vitest';

import type { RuleBind } from '../../api/core';
import { briefFor } from './prompt';

const SCHEMA = 'You write PostgreSQL validation queries.\n\nSCHEMA\n------\nCREATE TABLE "PersonName" (\n);\n';

const bind = (over: Partial<RuleBind> = {}): RuleBind => ({
  name: 'HireCode',
  description: '',
  kind: 'text',
  value: 'HIRE',
  ...over,
});

describe('the brief', () => {
  it('is the schema alone where the rule compares against nothing named', () => {
    expect(briefFor(SCHEMA, [])).toBe(SCHEMA.trimEnd());
  });

  it('is nothing at all before the schema has arrived', () => {
    // The button is disabled until then; this is the second line of defence,
    // because a brief of bind variables and no tables is worse than none.
    expect(briefFor('', [bind()])).toBe('');
  });

  it('names each value in braces, with what it is for and what it is set to', () => {
    const brief = briefFor(SCHEMA, [
      bind({ description: 'The word this customer uses for a hire' }),
      bind({ name: 'Legislations', kind: 'list', value: 'GB, US', description: '' }),
    ]);
    expect(brief).toContain('- {HireCode} — The word this customer uses for a hire (text, configured as HIRE)');
    expect(brief).toContain('- {Legislations} — a list, configured as GB, US');
    // And the schema is still all there, above it.
    expect(brief.startsWith(SCHEMA.trimEnd())).toBe(true);
  });

  it('says what a brace is, so the value is not written in and not quoted', () => {
    const brief = briefFor(SCHEMA, [bind()]);
    expect(brief).toContain('Do not write the value itself');
    expect(brief).toContain('do not');
    expect(brief).toContain('as a SQL');
  });

  it('says so when a value has not been set yet', () => {
    expect(briefFor(SCHEMA, [bind({ value: '  ' })])).toContain('configured as nothing yet');
  });

  it('leaves out a row nobody has named, which is not a variable yet', () => {
    const brief = briefFor(SCHEMA, [bind({ name: '  ', value: '' })]);
    expect(brief).toBe(SCHEMA.trimEnd());
  });
});
