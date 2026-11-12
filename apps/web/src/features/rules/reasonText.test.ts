/* What the reason box offers, and when.
 *
 * The rule it has to keep is the library's own: a reason may name what the
 * SELECT returns and nothing else, because that is all the run has in hand
 * for a flagged record. A box that offered the component's ninety columns
 * would be offering eighty-seven the save refuses.
 */

import { describe, expect, it } from 'vitest';

import type { SchemaColumn } from '../../api/runs';
import { offersFor, typedAt } from './reasonText';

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

const COLUMNS: SchemaColumn[] = [
  column('line_number', { type: 'integer', kind: 'load', attribute: '', note: '1-based line' }),
  column('load_id', { type: 'varchar(40)', kind: 'load', attribute: '' }),
  column('PersonNumber', { key: true, note: 'user key' }),
  column('LastName', { required: true }),
  column('LegislationCode'),
];

const offers = (returned: string[], typed = '') =>
  offersFor(returned, COLUMNS, 'PersonName', typed).map((o) => o.token);

describe('the brace being typed', () => {
  it('is what a name goes in over, braces and all', () => {
    expect(typedAt('No last name for {Person', 24)).toEqual({ from: 17, to: 24, text: 'Person' });
    expect(typedAt('{', 1)).toEqual({ from: 0, to: 1, text: '' });
  });

  it('is nothing where the caret is in the sentence', () => {
    // A reason is mostly prose, and prose must not keep opening a list.
    expect(typedAt('No last name for this record', 28)).toBeNull();
    // A brace already closed is a name already written.
    expect(typedAt('{PersonName.LastName} is blank', 30)).toBeNull();
    // And a brace does not reach across a line.
    expect(typedAt('{Person\nis blank', 16)).toBeNull();
  });
});

describe('what it offers', () => {
  it('is what the query returns, and not the rest of the component', () => {
    expect(offers(['line_number', 'PersonNumber'])).toEqual(['{PersonName.PersonNumber}']);
  });

  it('leaves out the console’s own bookkeeping, which is not the record’s', () => {
    // The finding already says which line it is; `{line_number}` in the
    // sentence says it twice and `{load_id}` says nothing to anybody.
    expect(offers(['line_number', 'load_id', 'LastName'])).toEqual(['{PersonName.LastName}']);
  });

  it('falls back to the component’s own where the query cannot be read', () => {
    // A `SELECT *` returns everything and says nothing: the server has no
    // opinion there either, so neither has the box.
    expect(offers([])).toEqual(['{PersonName.PersonNumber}', '{PersonName.LastName}', '{PersonName.LegislationCode}']);
  });

  it('finds a name by its first letters, its words, or the table in front', () => {
    const returned = ['PersonNumber', 'LastName', 'LegislationCode'];
    expect(offers(returned, 'pn')[0]).toBe('{PersonName.PersonNumber}');
    expect(offers(returned, 'name')[0]).toBe('{PersonName.LastName}');
    expect(offers(returned, 'personname.leg')[0]).toBe('{PersonName.LegislationCode}');
  });

  it('is empty where nothing answers, which is what keeps the list shut', () => {
    expect(offers(['PersonNumber'], 'zqx')).toEqual([]);
  });

  it('says what each one holds, so it can be chosen and not only inserted', () => {
    const [first] = offersFor(['PersonNumber'], COLUMNS, 'PersonName', '');
    expect(first?.said).toBe('user key');
    const [plain] = offersFor(['LegislationCode'], COLUMNS, 'PersonName', '');
    expect(plain?.said).toBe('varchar(240)');
  });

  it('writes the token unqualified where there is no table to name', () => {
    // A rule past one component reads `staging`, and the schema call has not
    // answered yet on the first render.
    expect(offersFor(['LastName'], COLUMNS, '', '')[0]?.token).toBe('{LastName}');
  });
});
