/* The brief handed to an assistant this console is not talking to.
 *
 * The schema half is the server's and is not second-guessed here. What is
 * checked is the half the server cannot write: the values this rule compares
 * against are declared in the editor, and a model that is not told about
 * them writes one customer's word into the logic - or, worse, invents a
 * brace of its own, which the library refuses when the rule is saved.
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
  it('is nothing at all before the schema has arrived', () => {
    // The button is disabled until then; this is the second line of defence,
    // because a brief of bind variables and no tables is worse than none.
    expect(briefFor('', [bind()])).toBe('');
  });

  it('keeps the schema whole, above whatever it adds', () => {
    expect(briefFor(SCHEMA, [bind()]).startsWith(SCHEMA.trimEnd())).toBe(true);
  });

  it('names each value in braces, with what it is for and what it is set to', () => {
    const brief = briefFor(SCHEMA, [
      bind({ description: 'The word this customer uses for a hire' }),
      bind({ name: 'Legislations', kind: 'list', value: 'GB, US' }),
    ]);
    expect(brief).toContain('- {HireCode} — The word this customer uses for a hire (text, configured as HIRE)');
    expect(brief).toContain('- {Legislations} — a list, configured as GB, US');
  });

  it('shows each kind as it is actually written in a query', () => {
    // The list is the one that is not obvious: the commas come with the
    // value and the parentheses do not, so `IN {Codes}` will not parse.
    expect(briefFor(SCHEMA, [bind()])).toContain('Written: <column> = {HireCode}');
    expect(briefFor(SCHEMA, [bind({ name: 'Codes', kind: 'list', value: 'A' })])).toContain(
      'Written: <column> NOT IN ({Codes})',
    );
    expect(briefFor(SCHEMA, [bind({ name: 'Heads', kind: 'number', value: '5' })])).toContain(
      'Written: <column> > {Heads}',
    );
  });

  it('says a brace is never quoted, which is the mistake that will not parse', () => {
    const brief = briefFor(SCHEMA, [bind()]);
    expect(brief).toContain("'{HireCode}' is wrong");
    expect(brief).toContain("''HIRE''");
  });

  it('forbids inventing one, in those words', () => {
    // A model asked for a configurable check will happily make up a brace,
    // and the library refuses the rule when it is saved.
    const brief = briefFor(SCHEMA, [bind()]);
    expect(brief).toContain('Use ONLY the names listed below');
    expect(brief.replace(/\s+/g, ' ')).toContain('Do not invent one, do not rename one');
    expect(brief).toContain('This rule declares these, and only these:');
  });

  it('says so, and still forbids it, where the rule declares none', () => {
    // The dangerous case: nothing to list, so nothing to say - and a model
    // left to guess writes `{HireCode}` because the example had one.
    const brief = briefFor(SCHEMA, []);
    expect(brief).toContain('This rule declares none at all');
    expect(brief).toContain('no braces except {component}');
    expect(brief).toContain('Use ONLY the names listed below');
  });

  it('says so when a value has not been set yet', () => {
    expect(briefFor(SCHEMA, [bind({ value: '  ' })])).toContain('configured as nothing yet');
  });

  it('leaves out a row nobody has named, which is not a variable yet', () => {
    expect(briefFor(SCHEMA, [bind({ name: '  ', value: '' })])).toContain('This rule declares none at all');
  });
});
