/* What the box offers while a rule is being typed.
 *
 * The names are not the author's own: a column is `"PersonNumber"` because
 * the registry spelt it that way and PostgreSQL folds an unquoted name. What
 * these check is that reaching for one takes a guess at neither - the word
 * typed finds it without its quotes or its capitals, and what goes in is the
 * name written as SQL has to write it.
 */

import { describe, expect, it } from 'vitest';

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
  columns: [
    column('line_number', { type: 'integer', note: '1-based line in the HDL file', kind: 'load' }),
    column('PersonNumber', { key: true }),
    column('LegislationCode'),
  ],
};

const LOOKUP: SchemaTable = {
  name: 'lookup_values',
  sqlName: 'lookup_values',
  componentId: null,
  description: 'The values the pod permits, by lookup',
  reference: true,
  columns: [column('lookup_type'), column('line_number', { type: 'integer' })],
};

const tables = [PERSON, LOOKUP];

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

describe('what fits where the caret is', () => {
  it('offers the columns of the rows being validated, the console’s own first', () => {
    const { offers } = suggest('SELECT l', 8, tables);
    expect(offers[0]).toMatchObject({ token: 'line_number', kind: 'column' });
    expect(offers[0]?.said).toContain('1-based line');
  });

  it('finds a column without its quotes or its capitals', () => {
    const { offers, from, to } = suggest('SELECT line_number, person', 26, tables);
    expect(offers[0]?.token).toBe('"PersonNumber"');
    // And goes in over what was typed, not after it.
    expect([from, to]).toEqual([20, 26]);
  });

  it('offers a table after FROM, the wildcard first', () => {
    const { offers } = suggest('SELECT line_number FROM ', 24, tables);
    expect(offers[0]?.token).toBe(WILDCARD);
    expect(offers.map((o) => o.token)).toContain('"PersonName"');
    expect(offers.every((o) => o.kind === 'table')).toBe(true);
  });

  it('is back to columns past the table', () => {
    const sql = 'SELECT line_number FROM {component} WHERE legis';
    const { offers } = suggest(sql, sql.length, tables);
    expect(offers[0]?.token).toBe('"LegislationCode"');
  });

  it('offers the words a rule is built out of', () => {
    const sql = 'SELECT line_number FROM {component} WHERE "PersonNumber" is n';
    const { offers } = suggest(sql, sql.length, tables);
    expect(offers.map((o) => o.token)).toContain('IS NOT NULL');
  });

  it('offers names only once a quote says a name is what this is', () => {
    const sql = 'SELECT line_number FROM {component} WHERE "l';
    const { offers } = suggest(sql, sql.length, tables);
    expect(offers.every((o) => o.kind !== 'word')).toBe(true);
    expect(offers.map((o) => o.token)).toContain('"LegislationCode"');
  });

  it('names a column once, under the first table that has it', () => {
    const { offers } = suggest('SELECT line', 11, tables);
    expect(offers.filter((o) => o.token === 'line_number')).toHaveLength(1);
  });

  it('says which reference table a column is in', () => {
    const { offers } = suggest('SELECT lookup', 13, tables);
    expect(offers[0]?.said).toContain('lookup_values');
  });

  it('offers no more than a list that can be read down', () => {
    const { offers } = suggest('SELECT ', 7, tables);
    expect(offers.length).toBeLessThanOrEqual(MOST);
  });

  it('offers nothing it has nothing to offer from', () => {
    expect(suggest('SELECT zzz', 10, tables).offers).toEqual([]);
    expect(suggest('SELECT p', 8, []).offers.every((o) => o.kind === 'word')).toBe(true);
  });
});
