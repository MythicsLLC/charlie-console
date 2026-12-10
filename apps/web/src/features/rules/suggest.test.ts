/* What the box offers while a rule is being typed.
 *
 * The names are not the author's own: a column is `"PersonNumber"` because
 * the registry spelt it that way and PostgreSQL folds an unquoted name. What
 * these check is that reaching for one takes a guess at neither half - the
 * word typed finds the name without its quotes or its capitals, and what
 * fits where the caret is comes up first.
 *
 * First, not alone. Nothing is kept out of the list: a rule that compares
 * two columns, or names a table inside a subquery, is unusual and is exactly
 * the rule whose author needs the names most.
 */

import { describe, expect, it } from 'vitest';

import type { RuleBind } from '../../api/core';
import type { SchemaColumn, SchemaTable } from '../../api/runs';
import { WILDCARD } from './sqlText';
import { MOST, suggest, wordAt } from './suggest';

function column(name: string, extra: Partial<SchemaColumn> = {}): SchemaColumn {
  return {
    name,
    sqlName: /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name}"`,
    type: 'varchar(240)',
    note: '',
    kind: 'template',
    attribute: name,
    required: false,
    key: false,
    ...extra,
  };
}

const PERSON: SchemaTable = {
  name: 'PersonName',
  sqlName: '"PersonName"',
  componentId: 1,
  description: 'Rows from the transformed PersonName file. One row per record.',
  reference: false,
  loaded: null,
  loadedAt: null,
  rowCount: 0,
  report: '',
  columns: [
    column('line_number', { type: 'integer', note: '1-based line in the HDL file', kind: 'load' }),
    column('load_id', { type: 'varchar(40)', note: 'identifies one load', kind: 'load' }),
    column('unreadable', { type: 'jsonb', kind: 'load' }),
    column('PersonNumber', { key: true, note: 'user key' }),
    column('LegislationCode'),
    column('EffectiveStartDate', { type: 'date' }),
  ],
};

const LOOKUP: SchemaTable = {
  name: 'lookup_values',
  sqlName: 'lookup_values',
  componentId: null,
  description: 'The values the pod permits, by lookup',
  reference: true,
  loaded: null,
  loadedAt: null,
  rowCount: 0,
  report: '',
  columns: [
    column('lookup_type'),
    column('line_number', { type: 'integer' }),
    column('effective_start_date', { type: 'date' }),
  ],
};

const tables = [PERSON, LOOKUP];

const FLAGGED: RuleBind = {
  name: 'Flagged',
  description: 'The legislations this customer loads nothing under',
  kind: 'list',
  value: 'US',
};

/** What the list would show, in order. */
const shown = (sql: string, binds: RuleBind[] = [FLAGGED]): string[] =>
  suggest(sql, sql.length, tables, binds).offers.map((offer) => offer.token);

describe('the word being typed', () => {
  it('is what a name goes in over', () => {
    expect(wordAt('SELECT line', 11)).toEqual({ from: 7, to: 11, text: 'line' });
    // The quote belongs to it, or taking `"PersonNumber"` would leave three.
    expect(wordAt('SELECT "Per', 11)).toEqual({ from: 7, to: 11, text: '"Per' });
    expect(wordAt('SELECT "', 8)).toEqual({ from: 7, to: 8, text: '"' });
  });

  it('is empty between words, which is what keeps the list shut', () => {
    expect(wordAt('SELECT ', 7).text).toBe('');
    expect(wordAt('WHERE a = ', 10).text).toBe('');
  });
});

describe('what was typed', () => {
  it('finds a name without its quotes or its capitals', () => {
    expect(shown('SELECT person')[0]).toBe('"PersonNumber"');
    const { from, to } = suggest('SELECT line_number, person', 26, tables);
    // And goes in over what was typed, not after it.
    expect([from, to]).toEqual([20, 26]);
  });

  it('finds it by the word inside it, where that is what was remembered', () => {
    // `Number` starts a word in `PersonNumber` as surely as `Person` does -
    // and in `line_number`, which is why both are offered and the one
    // nearer the top of the table reads first.
    expect(shown('SELECT number').slice(0, 2)).toEqual(['line_number', '"PersonNumber"']);
    expect(shown('SELECT code')[0]).toBe('"LegislationCode"');
    expect(shown('SELECT date')[0]).toBe('"EffectiveStartDate"');
  });

  it('finds it by its first letters', () => {
    expect(shown('SELECT pn')[0]).toBe('"PersonNumber"');
    expect(shown('SELECT esd')[0]).toBe('"EffectiveStartDate"');
  });

  it('finds the words of SQL run together', () => {
    expect(shown('SELECT line_number FROM {component} WHERE "x" isnotn')[0]).toBe('IS NOT NULL');
    expect(shown('SELECT line_number FROM {component} WHERE "x" IS NULL groupb')[0]).toBe('GROUP BY');
  });

  it('falls back to a letter at a time, for a name half remembered', () => {
    expect(shown('SELECT lnmb')).toContain('line_number');
  });

  it('stops falling back as soon as something answers properly', () => {
    // `lin` is the start of `line_number` and a scattered reading of
    // `"LegislationCode"`; offering both says the second is a candidate.
    expect(shown('SELECT lin')).toEqual(['line_number']);
  });

  it('prefers what starts with it to what merely holds it', () => {
    const offers = shown('SELECT lo');
    expect(offers.indexOf('load_id')).toBeLessThan(offers.indexOf('lookup_type'));
  });
});

describe('what fits where the caret is', () => {
  it('offers the columns of the rows being validated first, the console’s own at the top', () => {
    const offers = shown('SELECT ');
    expect(offers[0]).toBe('line_number');
    expect(offers.slice(0, 4)).toContain('"PersonNumber"');
    // The rest of the bookkeeping is not what a rule is about, and reads
    // after the columns that are.
    expect(offers.indexOf('"LegislationCode"')).toBeLessThan(offers.indexOf('load_id'));
  });

  it('offers a table after FROM, the wildcard first, and nothing else', () => {
    // Nothing was typed, so nothing was asked for by name: this is the list
    // of what belongs here, and a column read into it would be noise.
    expect(shown('SELECT line_number FROM ')).toEqual([WILDCARD, '"PersonName"', 'lookup_values']);
  });

  it('offers the other half of a word that is only half of one', () => {
    // `IS NULL` after `IS ` would be `IS IS NULL`, and there is no third
    // thing `IS ` could be reaching for.
    expect(shown('SELECT line_number FROM {component} WHERE "a" IS ')).toEqual(['NULL', 'NOT NULL']);
    expect(shown('SELECT line_number FROM {component} WHERE "a" IS NOT ')[0]).toBe('NULL');
    expect(shown('SELECT line_number FROM {component} ORDER ')).toEqual(['BY']);
  });

  it('offers the clause that follows a table that is named', () => {
    expect(shown('SELECT line_number FROM {component} ')[0]).toBe('WHERE');
  });

  it('offers what to say about a column once it has one', () => {
    const offers = shown('SELECT line_number FROM {component} WHERE "PersonNumber" ');
    expect(offers.slice(0, 2)).toEqual(['IS NULL', 'IS NOT NULL']);
  });

  it('reads a condition that is finished as finished', () => {
    // `NULL` is a value, not the start of anything: what follows `IS NULL`
    // is what follows any condition.
    expect(shown('SELECT line_number FROM {component} WHERE "a" IS NULL ').slice(0, 2)).toEqual(['AND', 'OR']);
    expect(shown('SELECT line_number FROM {component} WHERE "a" = 1 ').slice(0, 2)).toEqual(['AND', 'OR']);
  });

  it('offers the rule’s own values where a value goes', () => {
    // The whole point of a bind variable: `= ` is where this customer's word
    // for the thing belongs, and the name of it is what the author wants.
    expect(shown('SELECT line_number FROM {component} WHERE "LegislationCode" = ')[0]).toBe('{Flagged}');
    expect(shown('SELECT line_number FROM {component} WHERE "LegislationCode" IN (')[0]).toBe('{Flagged}');
    // Said by what it is for, so two of them are told apart.
    const { offers } = suggest('WHERE a = ', 10, tables, [FLAGGED]);
    expect(offers[0]?.said).toBe('The legislations this customer loads nothing under');
  });

  it('keeps nothing out, wherever the caret is', () => {
    // A rule that compares two columns is unusual, and its author needs the
    // names more than anybody.
    expect(shown('SELECT line_number FROM {component} WHERE "a" = legis')).toContain('"LegislationCode"');
    // As is one that names a table in a subquery.
    expect(shown('SELECT line_number FROM {component} WHERE id IN (SELECT id FROM lookup')).toContain('lookup_values');
  });

  it('is not fooled by a word inside a value or a comment', () => {
    // `'%from%'` is a pattern, not a clause, and a line struck out is struck
    // out: both would otherwise leave the box offering tables.
    expect(shown('SELECT line_number FROM {component} WHERE "n" LIKE \'%from%\' AND legis')[0]).toBe(
      '"LegislationCode"',
    );
    expect(shown('-- from the pod\nSELECT lin')[0]).toBe('line_number');
  });

  it('offers a value by its name, brace and all', () => {
    // The brace belongs to the word, so taking the offer leaves one pair.
    const { from, to, offers } = suggest('WHERE "a" IN ({Hire', 19, tables, [{ ...FLAGGED, name: 'HireCodes' }]);
    expect(offers[0]?.token).toBe('{HireCodes}');
    expect([from, to]).toEqual([14, 19]);
  });

  it('reads the tables the query has actually named before a stranger’s', () => {
    // `effective_start_date` is in a reference table this query has not
    // joined; the column of the table it is written against comes first.
    expect(shown('SELECT line_number FROM {component} WHERE eff')).toEqual([
      '"EffectiveStartDate"',
      'effective_start_date',
    ]);
    // Joined, and it is no longer a stranger: what the author is reaching
    // for is the column of the table they just named.
    expect(shown('SELECT line_number FROM lookup_values WHERE eff')[0]).toBe('effective_start_date');
  });

  it('reads a qualified name as the table it names', () => {
    // Its own columns and no others, whether it was named or aliased - and
    // through the wildcard, which is how a rule names its own table.
    expect(shown('SELECT line_number FROM lookup_values WHERE lookup_values.')).toEqual([
      'lookup_type',
      'line_number',
      'effective_start_date',
    ]);
    const aliased = shown('SELECT line_number FROM {component} p WHERE p.');
    expect(aliased).toContain('"PersonNumber"');
    expect(aliased).not.toContain('lookup_type');
  });

  it('offers names only, once a quote says a name is what this is', () => {
    const { offers } = suggest('SELECT line_number FROM {component} WHERE "l', 44, tables);
    expect(offers.every((offer) => offer.kind !== 'word')).toBe(true);
    expect(offers.map((offer) => offer.token)).toContain('"LegislationCode"');
  });
});

describe('the list itself', () => {
  it('names a column once, under the first table that has it', () => {
    expect(shown('SELECT line').filter((token) => token === 'line_number')).toHaveLength(1);
  });

  it('says which reference table a column is in', () => {
    const { offers } = suggest('SELECT lookup', 13, tables);
    expect(offers[0]?.said).toContain('lookup_values');
  });

  it('puts what the SELECT already returns under what it does not', () => {
    const offers = shown('SELECT line_number, l');
    expect(offers.indexOf('"LegislationCode"')).toBeLessThan(offers.indexOf('line_number'));
  });

  it('is no longer than a list that can be read down', () => {
    expect(shown('SELECT ').length).toBeLessThanOrEqual(MOST);
  });

  it('is empty where nothing answers at all', () => {
    expect(shown('SELECT zqx')).toEqual([]);
  });
});
