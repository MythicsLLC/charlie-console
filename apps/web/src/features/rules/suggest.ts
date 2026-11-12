/* What the SQL box offers while somebody is writing a rule in it.
 *
 * A rule is written against one component's staging table, whose columns are
 * named after the attributes the customer loads - `"PersonNumber"`,
 * `"LegislationCode"`, `flex3` - beside the console's own `line_number`. A
 * column is not `personnumber`: PostgreSQL folds an unquoted name, so every
 * one of them has to be typed in quotes, spelt as the registry spelt it. An
 * author who has to remember both halves of that writes `SELECT lastname`
 * and finds out at the save.
 *
 * So the names are offered as they are typed, written as SQL has to write
 * them. Where the caret is decides what fits there: after FROM or JOIN a
 * table, anywhere else a column - and beside them the words a rule is built
 * out of, because `IS NOT NULL` and `NOT IN (` are what the check usually
 * turns out to be.
 *
 * Pure, and here rather than in the editor beside it, so what is offered can
 * be checked without a browser to type in.
 */

import type { SchemaColumn, SchemaTable } from '../../api/runs';
import { WILDCARD } from './sqlText';

/** One thing the box can put in: what goes in, and why it is being offered.
 *  `kind` is what it is, which is what the list says beside it. */
export interface Offer {
  token: string;
  said: string;
  kind: 'column' | 'table' | 'word';
}

/** The word the caret is in, and where it stands - so taking an offer
 *  replaces what was typed rather than adding to it. */
export interface Word {
  from: number;
  to: number;
  text: string;
}

export interface Suggestion extends Word {
  offers: Offer[];
}

/** How many to show. The box is a few lines tall and the list is read, not
 *  scrolled: past ten the author is faster typing the name. */
export const MOST = 10;

/** What is being typed, read backwards from the caret: a name, or the quote
 *  that opens one. The quote is part of it, so taking `"PersonNumber"`
 *  leaves one pair of quotes rather than three. */
const TYPED = /"?[A-Za-z_][A-Za-z0-9_]*$|"$/;

/** Words a table name follows. */
const TABLE_AFTER = new Set(['FROM', 'JOIN', 'INTO', 'UPDATE']);

/** And the ones a value or a column follows. Only these two sets decide: a
 *  name that is neither is an alias or a column already written, which says
 *  nothing about what comes next, so the reading carries on past it. */
const VALUE_AFTER = new Set([
  'SELECT',
  'DISTINCT',
  'WHERE',
  'AND',
  'OR',
  'NOT',
  'ON',
  'BY',
  'GROUP',
  'ORDER',
  'HAVING',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'IN',
  'IS',
  'LIKE',
  'BETWEEN',
  'AS',
]);

const WORDS = /[A-Za-z_][A-Za-z0-9_]*/g;

/** The words a rule is built out of, with what each one does in one.
 *
 *  Not a dialect: these are the pieces a validation rule actually turns out
 *  to be made of - a column that must hold something, a value that has to be
 *  one of a list, a count per key - and each goes in ready to be finished. */
const WORD_OFFERS: readonly Offer[] = [
  { token: 'SELECT', said: 'What each finding returns, line_number first', kind: 'word' },
  { token: 'FROM', said: 'The table the rows are in', kind: 'word' },
  { token: 'WHERE', said: 'What makes a record a finding', kind: 'word' },
  { token: 'AND', said: 'Both have to hold', kind: 'word' },
  { token: 'OR', said: 'Either one holds', kind: 'word' },
  { token: 'IS NULL', said: 'The column holds no value', kind: 'word' },
  { token: 'IS NOT NULL', said: 'The column holds one', kind: 'word' },
  { token: 'IN (', said: 'One of these values', kind: 'word' },
  { token: 'NOT IN (', said: 'None of these values', kind: 'word' },
  { token: 'LIKE', said: "A pattern: '%' is any run of characters", kind: 'word' },
  { token: 'BETWEEN', said: 'Within two values, both counted', kind: 'word' },
  { token: 'COALESCE(', said: 'The first of these that is not null', kind: 'word' },
  { token: 'TRIM(', said: 'Without the spaces either side', kind: 'word' },
  { token: 'UPPER(', said: 'In capitals, to compare without case', kind: 'word' },
  { token: 'LOWER(', said: 'In lower case, to compare without case', kind: 'word' },
  { token: 'LENGTH(', said: 'How many characters it holds', kind: 'word' },
  { token: 'CAST(', said: 'Read as another type: CAST(x AS integer)', kind: 'word' },
  { token: 'CASE WHEN', said: 'One answer per condition', kind: 'word' },
  { token: 'COUNT(*)', said: 'How many rows, for a duplicate check', kind: 'word' },
  { token: 'GROUP BY', said: 'One row per value, to count by it', kind: 'word' },
  { token: 'HAVING', said: 'What makes a group a finding', kind: 'word' },
  { token: 'ORDER BY', said: 'The order the findings read in', kind: 'word' },
  { token: 'EXISTS (', said: 'Any row at all answers this', kind: 'word' },
  { token: 'NOT EXISTS (', said: 'No row does, which is the usual check', kind: 'word' },
  { token: 'LEFT JOIN', said: 'Keep every row, matched or not', kind: 'word' },
  { token: 'JOIN', said: 'Only the rows that match', kind: 'word' },
  { token: 'ON', said: 'What the two tables are joined by', kind: 'word' },
  { token: 'DISTINCT', said: 'One row per distinct value', kind: 'word' },
];

/** What is being typed, and where it stands. Empty where the caret is not in
 *  a name at all, which is what keeps the list shut between words. */
export function wordAt(sql: string, at: number): Word {
  const found = TYPED.exec(sql.slice(0, at));
  const text = found ? found[0] : '';
  return { from: at - text.length, to: at, text };
}

/** What belongs where the caret is: the table a FROM is reaching for, or a
 *  column. Read backwards from the caret, because the word that decides is
 *  the last one that was a keyword at all. */
export function wants(sql: string, at: number): 'table' | 'column' {
  const words = sql.slice(0, at).match(WORDS) ?? [];
  for (let i = words.length - 1; i >= 0; i -= 1) {
    const word = words[i]!.toUpperCase();
    if (TABLE_AFTER.has(word)) return 'table';
    if (VALUE_AFTER.has(word)) return 'column';
  }
  return 'column';
}

/** What a column is, said in the words the author is choosing by: what it
 *  holds, the attribute behind it where the name does not say, and its
 *  type. A reference table's column says which table it is in. */
function says(table: SchemaTable, column: SchemaColumn): string {
  const holds = column.note || (column.attribute === column.name ? '' : column.attribute);
  return [table.reference ? table.name : '', holds, column.type].filter(Boolean).join(' · ');
}

/** Every column a rule here may name, the rows being validated first and
 *  each name written as SQL has to write it. One per name: a column of the
 *  same name in two reference tables is one offer, under the first. */
export function columns(tables: readonly SchemaTable[]): Offer[] {
  const out: Offer[] = [];
  const seen = new Set<string>();
  for (const table of tables) {
    for (const column of table.columns) {
      if (seen.has(column.sqlName)) continue;
      seen.add(column.sqlName);
      out.push({ token: column.sqlName, said: says(table, column), kind: 'column' });
    }
  }
  return out;
}

/** And every table, the wildcard first: a rule names the component it runs
 *  against that way, so that it can move. */
export function tablesOf(tables: readonly SchemaTable[]): Offer[] {
  return [
    { token: WILDCARD, said: 'The table holding the rows being validated', kind: 'table' },
    ...tables.map((table) => ({
      token: table.sqlName,
      said: table.description,
      kind: 'table' as const,
    })),
  ];
}

/** Those of them the typed word reaches: what starts with it first, then
 *  what holds it anywhere. Case and quotes are not part of the question -
 *  `person` finds `"PersonNumber"` - because they are exactly what the
 *  author is being saved from typing. */
export function matching(offers: readonly Offer[], typed: string): Offer[] {
  const text = typed.replace(/"/g, '').toLowerCase();
  // A quote means a name: the words of SQL are never written in one.
  const held = typed.startsWith('"') ? offers.filter((o) => o.kind !== 'word') : offers;
  if (!text) return held.slice(0, MOST);
  const starts: Offer[] = [];
  const holds: Offer[] = [];
  for (const offer of held) {
    const name = offer.token.replace(/"/g, '').toLowerCase();
    if (name.startsWith(text)) starts.push(offer);
    else if (name.includes(text)) holds.push(offer);
  }
  return [...starts, ...holds].slice(0, MOST);
}

/** What to offer at this caret: the word being typed, where it stands, and
 *  what fits there. An empty word still answers - that is what Ctrl+Space
 *  asks for - and the box decides whether to open the list for it. */
export function suggest(sql: string, at: number, tables: readonly SchemaTable[] = []): Suggestion {
  const word = wordAt(sql, at);
  const all = wants(sql, word.from) === 'table' ? tablesOf(tables) : [...columns(tables), ...WORD_OFFERS];
  return { ...word, offers: matching(all, word.text) };
}
