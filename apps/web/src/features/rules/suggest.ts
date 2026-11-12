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
 * So the names are offered as they are typed. Two questions decide what is
 * offered, and the second is the one that makes the list worth reading:
 *
 *   What fits here? The query is read up to the caret - its literals and
 *   comments thrown away, so a `'%from%'` in a LIKE is not mistaken for a
 *   clause - and what stands before it says what comes next. After FROM a
 *   table; after a column in a WHERE an operator; after `=` or `IN (` a
 *   value, which is where this rule's bind variables belong; after a
 *   finished condition the clause that follows it.
 *
 *   What was typed? `pn` is `"PersonNumber"` and `number` is too - the
 *   capitals and the underscores are where a name's words start, and that is
 *   what somebody types at. A name found by its first letters beats one
 *   found in the middle, and both beat one found a letter at a time.
 *
 * Neither is a filter. What fits here sorts to the top rather than keeping
 * the rest out, because a list that is usually right and sometimes empty is
 * worse than one that is always right at the top: an author who is doing
 * something unusual - comparing two columns, naming a table in a subquery -
 * still finds what they are reaching for under what they typed.
 *
 * Pure, and here rather than in the editor beside it, so what is offered can
 * be checked without a browser to type in.
 */

import type { RuleBind } from '../../api/core';
import type { SchemaColumn, SchemaTable } from '../../api/runs';
import { WILDCARD, WILDCARD_NAME } from './sqlText';

/** One thing the box can put in: what goes in, and why it is being offered.
 *  `kind` is what it is, which is what decides where it sorts. */
export interface Offer {
  token: string;
  said: string;
  kind: 'column' | 'table' | 'bind' | 'word';
  /** Only on a word: the places it belongs, so `IS NOT NULL` comes up
   *  against a column and `GROUP BY` against a finished one. */
  where?: readonly Place[];
  /** Only on a column: the table it is in, so a query that has named its
   *  tables is offered theirs before a stranger's. */
  table?: string;
}

/** What the query is reaching for where the caret is: a table to read, a
 *  column, a value to compare against, something to say about the column
 *  just written (`operator`), what follows the condition just written
 *  (`next`), or the clause that follows a table (`clause`). */
export type Place = 'table' | 'column' | 'value' | 'operator' | 'next' | 'clause';

/** The word the caret is in, and where it stands - so taking an offer
 *  replaces what was typed rather than adding to it. */
export interface Word {
  from: number;
  to: number;
  text: string;
}

export interface Suggestion extends Word {
  place: Place;
  offers: Offer[];
}

/** How many to show. The box is a few lines tall and the list is read, not
 *  scrolled: past ten the author is faster typing the name. */
export const MOST = 10;

/** What is being typed, read backwards from the caret: a name, or the quote
 *  that opens one, or the brace. The quote is part of it, so taking
 *  `"PersonNumber"` leaves one pair of quotes rather than three, and the
 *  brace for the same reason. */
const TYPED = /["{]?[A-Za-z_][A-Za-z0-9_]*$|["{]$/;

/** The query read as pieces rather than characters. A literal keeps its
 *  place in the order and loses its text: `WHERE "note" LIKE '%from%'` is a
 *  condition with a value in it, not a FROM. */
interface Token {
  text: string;
  kind: 'word' | 'name' | 'value' | 'brace' | 'punct';
}

const TABLE_AFTER = new Set(['FROM', 'JOIN', 'INTO', 'UPDATE']);
const VALUE_AFTER = new Set(['IN', 'LIKE', 'ILIKE', 'BETWEEN', 'VALUES']);
const OPERATOR_AFTER = new Set(['IS', 'NOT']);
/** Words that are a value rather than the start of anything: what follows
 *  one is what follows any value. */
const VALUES = new Set(['NULL', 'TRUE', 'FALSE']);
const OPERATORS = new Set(['=', '<', '>', '!', '+', '-', '*', '/', '%', '|', '~']);

/** Every word that is SQL rather than somebody's name, which is how an alias
 *  is told from a keyword while the query is being read. */
const KEYWORDS = new Set([
  'ALL',
  'AND',
  'AS',
  'ASC',
  'BETWEEN',
  'BY',
  'CASE',
  'CAST',
  'COALESCE',
  'CROSS',
  'DESC',
  'DISTINCT',
  'ELSE',
  'END',
  'EXCEPT',
  'EXISTS',
  'FROM',
  'FULL',
  'GROUP',
  'HAVING',
  'ILIKE',
  'IN',
  'INNER',
  'INTERSECT',
  'INTO',
  'IS',
  'JOIN',
  'LEFT',
  'LIKE',
  'LIMIT',
  'NOT',
  'NULL',
  'OFFSET',
  'ON',
  'OR',
  'ORDER',
  'OUTER',
  'RIGHT',
  'SELECT',
  'THEN',
  'UNION',
  'UPDATE',
  'USING',
  'VALUES',
  'WHEN',
  'WHERE',
  'WITH',
]);

/** The words a rule is built out of, with what each one does in one and
 *  where it belongs.
 *
 *  Not a dialect: these are the pieces a validation rule actually turns out
 *  to be made of - a column that must hold something, a value that has to be
 *  one of a list, a count per key - and each goes in ready to be finished. */
const WORDS: readonly Offer[] = [
  { token: 'IS NULL', said: 'The column holds no value', kind: 'word', where: ['operator'] },
  { token: 'IS NOT NULL', said: 'The column holds one', kind: 'word', where: ['operator'] },
  { token: 'IN (', said: 'One of these values', kind: 'word', where: ['operator'] },
  { token: 'NOT IN (', said: 'None of these values', kind: 'word', where: ['operator'] },
  { token: 'LIKE', said: "A pattern: '%' is any run of characters", kind: 'word', where: ['operator'] },
  { token: 'NOT LIKE', said: 'Everything the pattern does not match', kind: 'word', where: ['operator'] },
  { token: 'BETWEEN', said: 'Within two values, both counted', kind: 'word', where: ['operator'] },
  { token: 'AND', said: 'Both have to hold', kind: 'word', where: ['next'] },
  { token: 'OR', said: 'Either one holds', kind: 'word', where: ['next'] },
  { token: 'WHERE', said: 'What makes a record a finding', kind: 'word', where: ['clause'] },
  { token: 'GROUP BY', said: 'One row per value, to count by it', kind: 'word', where: ['next', 'clause'] },
  { token: 'HAVING', said: 'What makes a group a finding', kind: 'word', where: ['next', 'clause'] },
  { token: 'ORDER BY', said: 'The order the findings read in', kind: 'word', where: ['next', 'clause'] },
  { token: 'LEFT JOIN', said: 'Keep every row, matched or not', kind: 'word', where: ['clause'] },
  { token: 'JOIN', said: 'Only the rows that match', kind: 'word', where: ['clause'] },
  { token: 'ON', said: 'What the two tables are joined by', kind: 'word', where: ['clause'] },
  { token: 'AS', said: 'Another name for it, here', kind: 'word', where: ['clause'] },
  { token: 'FROM', said: 'The table the rows are in', kind: 'word', where: ['clause'] },
  { token: 'SELECT', said: 'What each finding returns, line_number first', kind: 'word', where: ['clause'] },
  { token: 'DISTINCT', said: 'One row per distinct value', kind: 'word', where: ['column'] },
  { token: 'COUNT(*)', said: 'How many rows, for a duplicate check', kind: 'word', where: ['column'] },
  { token: 'COALESCE(', said: 'The first of these that is not null', kind: 'word', where: ['column', 'value'] },
  { token: 'TRIM(', said: 'Without the spaces either side', kind: 'word', where: ['column', 'value'] },
  { token: 'UPPER(', said: 'In capitals, to compare without case', kind: 'word', where: ['column', 'value'] },
  { token: 'LOWER(', said: 'In lower case, to compare without case', kind: 'word', where: ['column', 'value'] },
  { token: 'LENGTH(', said: 'How many characters it holds', kind: 'word', where: ['column', 'value'] },
  { token: 'SUBSTRING(', said: 'Part of it: SUBSTRING(x FROM 1 FOR 3)', kind: 'word', where: ['column', 'value'] },
  { token: 'NULLIF(', said: 'Null where the two are equal', kind: 'word', where: ['column', 'value'] },
  { token: 'CAST(', said: 'Read as another type: CAST(x AS integer)', kind: 'word', where: ['column', 'value'] },
  { token: 'CASE WHEN', said: 'One answer per condition', kind: 'word', where: ['column'] },
  { token: 'EXISTS (', said: 'Any row at all answers this', kind: 'word', where: ['operator', 'column'] },
  { token: 'NOT EXISTS (', said: 'No row does, which is the usual check', kind: 'word', where: ['operator', 'column'] },
  { token: 'NULL', said: 'No value at all', kind: 'word', where: ['value'] },
];

/** What follows the word that was just typed, where that word is only half
 *  of what it means. `IS NULL` after `IS ` would be `IS IS NULL`. */
const AFTER: Record<string, readonly Offer[]> = {
  ORDER: [{ token: 'BY', said: 'The order the findings read in', kind: 'word', where: ['clause'] }],
  GROUP: [{ token: 'BY', said: 'One row per value, to count by it', kind: 'word', where: ['clause'] }],
  IS: [
    { token: 'NULL', said: 'The column holds no value', kind: 'word', where: ['operator'] },
    { token: 'NOT NULL', said: 'The column holds one', kind: 'word', where: ['operator'] },
  ],
  NOT: [
    { token: 'NULL', said: 'The column holds one', kind: 'word', where: ['operator'] },
    { token: 'IN (', said: 'None of these values', kind: 'word', where: ['operator'] },
    { token: 'LIKE', said: 'Nothing the pattern matches', kind: 'word', where: ['operator'] },
    { token: 'BETWEEN', said: 'Outside the two values', kind: 'word', where: ['operator'] },
    { token: 'EXISTS (', said: 'No row at all answers this', kind: 'word', where: ['operator'] },
  ],
};

/** Which kind belongs where, best first. What fits sorts up; nothing is kept
 *  out, because the unusual rule is the one that needs the list most. */
const ORDER: Record<Place, Offer['kind'][]> = {
  table: ['table', 'word', 'column', 'bind'],
  column: ['column', 'word', 'bind', 'table'],
  value: ['bind', 'column', 'word', 'table'],
  operator: ['word', 'column', 'bind', 'table'],
  next: ['word', 'column', 'table', 'bind'],
  clause: ['word', 'column', 'table', 'bind'],
};

/** What is being typed, and where it stands. Empty where the caret is not in
 *  a name at all, which is what keeps the list shut between words. */
export function wordAt(sql: string, at: number): Word {
  const found = TYPED.exec(sql.slice(0, at));
  const text = found ? found[0] : '';
  return { from: at - text.length, to: at, text };
}

/** The index just past a quoted run, or the end of the query if it is still
 *  open. A doubled quote is an escaped one, exactly as PostgreSQL reads it. */
function past(sql: string, from: number, quote: string): number {
  let i = from + 1;
  while (i < sql.length) {
    if (sql[i] === quote) {
      if (sql[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  return sql.length;
}

/** The query as tokens: words, quoted names, braced names, the places
 *  literals and comments stood, and the punctuation between them. */
function lex(sql: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < sql.length) {
    const char = sql[i]!;
    if (char === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end + 1;
      continue;
    }
    if (char === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      continue;
    }
    if (char === "'") {
      out.push({ text: '', kind: 'value' });
      i = past(sql, i, "'");
      continue;
    }
    if (char === '"') {
      const end = past(sql, i, '"');
      out.push({ text: sql.slice(i + 1, end - 1).replace(/""/g, '"'), kind: 'name' });
      i = end;
      continue;
    }
    if (char === '{') {
      const end = sql.indexOf('}', i);
      if (end === -1) {
        i += 1;
        continue;
      }
      out.push({ text: sql.slice(i + 1, end).trim(), kind: 'brace' });
      i = end + 1;
      continue;
    }
    const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(i));
    if (word) {
      out.push({ text: word[0], kind: 'word' });
      i += word[0].length;
      continue;
    }
    const figure = /^[0-9][0-9.]*/.exec(sql.slice(i));
    if (figure) {
      out.push({ text: figure[0], kind: 'value' });
      i += figure[0].length;
      continue;
    }
    if (!/\s/.test(char)) out.push({ text: char, kind: 'punct' });
    i += 1;
  }
  return out;
}

/** Which clause the caret is in, read backwards: the thing being named
 *  belongs to the last clause that was opened, whatever has been written
 *  inside it since. */
function clauseOf(tokens: readonly Token[]): 'select' | 'from' | 'where' | 'by' {
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const token = tokens[i]!;
    if (token.kind !== 'word') continue;
    const word = token.text.toUpperCase();
    if (word === 'FROM' || word === 'JOIN' || word === 'UPDATE' || word === 'INTO') return 'from';
    if (word === 'WHERE' || word === 'ON' || word === 'HAVING') return 'where';
    if (word === 'BY') return 'by';
    if (word === 'SELECT') return 'select';
  }
  return 'select';
}

/** What the query is reaching for, from what stands before the caret. */
function placeOf(tokens: readonly Token[]): Place {
  const last = tokens[tokens.length - 1];
  if (!last) return 'column';
  const clause = clauseOf(tokens);
  // What follows what has just been written: inside a condition, a column is
  // waiting to be said something about, and a value has finished saying it.
  const after = (value: boolean): Place => (clause === 'where' ? (value ? 'next' : 'operator') : 'clause');
  if (last.kind === 'word') {
    const word = last.text.toUpperCase();
    if (TABLE_AFTER.has(word)) return 'table';
    if (VALUE_AFTER.has(word)) return 'value';
    if (OPERATOR_AFTER.has(word)) return 'operator';
    // Half of a clause, waiting for its other half.
    if (word === 'ORDER' || word === 'GROUP') return 'clause';
    // `IS NULL` is a condition that has been written, like any other.
    if (VALUES.has(word)) return after(true);
    // A keyword opens a list of something; anything else is a name already
    // written - an alias, or a column typed without its quotes.
    if (KEYWORDS.has(word)) return clause === 'from' ? 'table' : 'column';
    return after(false);
  }
  if (last.kind === 'name') return after(false);
  if (last.kind === 'brace' || last.kind === 'value') return after(true);
  if (last.text === ',') return clause === 'from' ? 'table' : 'column';
  if (last.text === '(') {
    const before = tokens[tokens.length - 2];
    const word = before?.kind === 'word' ? before.text.toUpperCase() : '';
    if (VALUE_AFTER.has(word)) return 'value';
    return 'column';
  }
  if (last.text === ')') return after(true);
  if (OPERATORS.has(last.text)) return 'value';
  return 'column';
}

/** The name a `t.` in front of the caret is reaching into, or null. */
function qualifier(tokens: readonly Token[]): string | null {
  if (tokens[tokens.length - 1]?.text !== '.') return null;
  const before = tokens[tokens.length - 2];
  if (!before || (before.kind !== 'name' && before.kind !== 'word' && before.kind !== 'brace')) {
    return null;
  }
  return before.kind === 'brace' ? WILDCARD_NAME : before.text;
}

/** Every name the query has given a table, its own and its aliases, each
 *  against the table it means. `{component}` and anything aliased to it
 *  stand for the rows being validated, which is the first table here. */
function named(tokens: readonly Token[], tables: readonly SchemaTable[]): Map<string, string> {
  const out = new Map<string, string>();
  const staging = tables[0]?.name ?? '';
  for (const table of tables) out.set(table.name.toLowerCase(), table.name);
  if (staging) out.set(WILDCARD_NAME, staging);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.kind !== 'word' || !TABLE_AFTER.has(token.text.toUpperCase())) continue;
    const of = tokens[i + 1];
    if (!of) break;
    const table =
      of.kind === 'brace' && of.text.toLowerCase() === WILDCARD_NAME
        ? staging
        : of.kind === 'name' || (of.kind === 'word' && !KEYWORDS.has(of.text.toUpperCase()))
          ? of.text
          : '';
    if (!table) continue;
    let at = i + 2;
    if (tokens[at]?.kind === 'word' && tokens[at]!.text.toUpperCase() === 'AS') at += 1;
    const alias = tokens[at];
    const word = alias?.kind === 'word' || alias?.kind === 'name' ? alias.text : '';
    if (word && !KEYWORDS.has(word.toUpperCase())) out.set(word.toLowerCase(), table);
  }
  return out;
}

/** The tables this query has named, by name. Empty before it names one,
 *  which is every query that is still being started. */
function inPlay(tokens: readonly Token[], tables: readonly SchemaTable[]): Set<string> {
  const out = new Set<string>();
  const staging = tables[0]?.name ?? '';
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.kind !== 'word' || !TABLE_AFTER.has(token.text.toUpperCase())) continue;
    const of = tokens[i + 1];
    if (!of) break;
    if (of.kind === 'brace' && of.text.toLowerCase() === WILDCARD_NAME) {
      if (staging) out.add(staging);
      continue;
    }
    if (of.kind === 'name' || (of.kind === 'word' && !KEYWORDS.has(of.text.toUpperCase()))) {
      const found = tables.find((table) => table.name.toLowerCase() === of.text.toLowerCase());
      if (found) out.add(found.name);
    }
  }
  return out;
}

/** Where a name's words start: the first letter, and every letter after an
 *  underscore, a space or a capital. `"PersonNumber"` is read at `Person`
 *  and at `Number`, which is where somebody types at. */
function heads(name: string): number[] {
  const out = [0];
  for (let i = 1; i < name.length; i += 1) {
    const char = name[i]!;
    const before = name[i - 1]!;
    if (!/[A-Za-z0-9]/.test(char)) continue;
    const started = !/[A-Za-z0-9]/.test(before);
    const hump = char >= 'A' && char <= 'Z' && !(before >= 'A' && before <= 'Z');
    if (started || hump) out.push(i);
  }
  return out;
}

/** How well a name answers what was typed, best first. Null is no answer at
 *  all, and leaves it out.
 *
 *  Exported because the reason box below the query matches the same way: an
 *  author reaching for `"PersonNumber"` types `pn`, `person` or `number` in
 *  either place, and being answered in one and not the other would read as a
 *  fault in whichever one came second. */
export function fit(token: string, typed: string): number | null {
  const name = token.replace(/["{}]/g, '');
  const lower = name.toLowerCase();
  if (!typed) return 1;
  if (lower === typed) return 0;
  if (lower.startsWith(typed)) return 1;
  const starts = heads(name);
  if (starts.some((at) => lower.startsWith(typed, at))) return 2;
  // The words run together, for `isnotnull` and `groupby`.
  if (lower.replace(/[^a-z0-9]/g, '').startsWith(typed.replace(/[^a-z0-9]/g, ''))) return 2;
  // Their first letters: `pn` is `"PersonNumber"`.
  if (
    starts
      .map((at) => lower[at])
      .join('')
      .startsWith(typed)
  )
    return 3;
  if (lower.includes(typed)) return 4;
  // A letter at a time, in order: the last thing to try, and the first thing
  // somebody half-remembering a name types.
  let at = 0;
  for (const char of typed) {
    at = lower.indexOf(char, at) + 1;
    if (at === 0) return null;
  }
  return 5;
}

/** What a column is, said in the words the author is choosing by: what it
 *  holds, the attribute behind it where the name does not say, and its
 *  type. A reference table's column says which table it is in. */
function says(table: SchemaTable, column: SchemaColumn): string {
  const holds = column.note || (column.attribute === column.name ? '' : column.attribute);
  return [table.reference ? table.name : '', holds, column.type].filter(Boolean).join(' · ');
}

/** The console's own bookkeeping, which is not what a rule is usually about.
 *  `line_number` is the exception and stays where it is: every rule that
 *  rejects the records it flags has to return it. */
const LATE = new Set(['load_id', 'unreadable']);

/** Every column a rule here may name, the rows being validated first and
 *  each name written as SQL has to write it. One per name: a column of the
 *  same name in two reference tables is one offer, under the first. */
export function columns(tables: readonly SchemaTable[], only = ''): Offer[] {
  const wanted = only.toLowerCase();
  const out: Offer[] = [];
  const seen = new Set<string>();
  for (const table of tables) {
    if (wanted && table.name.toLowerCase() !== wanted) continue;
    const first: Offer[] = [];
    const last: Offer[] = [];
    for (const column of table.columns) {
      if (seen.has(column.sqlName)) continue;
      seen.add(column.sqlName);
      const offer: Offer = {
        token: column.sqlName,
        said: says(table, column),
        kind: 'column',
        table: table.name,
      };
      (LATE.has(column.name) ? last : first).push(offer);
    }
    out.push(...first, ...last);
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

/** The rule's own values, by name. A value belongs where a value goes, which
 *  is the one place a column cannot be offered instead. */
function bindsOf(binds: readonly RuleBind[]): Offer[] {
  return binds
    .filter((bind) => bind.name.trim())
    .map((bind) => ({
      token: `{${bind.name}}`,
      said: bind.description || `A value this rule compares against: ${bind.value || 'not set'}`,
      kind: 'bind' as const,
    }));
}

/** What to offer at this caret: the word being typed, where it stands, what
 *  the query is reaching for there, and what answers it - what fits first,
 *  and what was typed deciding before that.
 *
 *  An empty word still answers: that is what Ctrl+Space asks for, and the
 *  box decides whether to open the list for it.
 */
export function suggest(
  sql: string,
  at: number,
  tables: readonly SchemaTable[] = [],
  binds: readonly RuleBind[] = [],
): Suggestion {
  const word = wordAt(sql, at);
  const tokens = lex(sql.slice(0, word.from));
  const place = placeOf(tokens);
  const typed = word.text.replace(/"/g, '').toLowerCase();

  // `t.` is not a guess: it names the table whose columns may follow, and
  // nothing else can.
  const into = qualifier(tokens);
  // The word before the caret may be half of what it means: `IS ` is waiting
  // for `NULL`, not for `IS NULL` again.
  const half = tokens[tokens.length - 1];
  const following = AFTER[half?.kind === 'word' ? half.text.toUpperCase() : ''];
  const all = into
    ? columns(tables, named(tokens, tables).get(into.toLowerCase()) ?? into)
    : following && !typed
      ? // Nothing but the halves that finish it: `IS ` is waiting for one of
        // two words and there is no third thing it could be reaching for.
        [...following]
      : [...(following ?? []), ...columns(tables), ...tablesOf(tables), ...bindsOf(binds), ...WORDS];

  // A quote says a name is what this is, and the words of SQL are never
  // written in one.
  const held = word.text.startsWith('"') ? all.filter((offer) => offer.kind !== 'word') : all;

  // What the SELECT list already returns. Still offered - a rule may return
  // a column twice over - but under what it does not.
  const written =
    clauseOf(tokens) === 'select'
      ? new Set(
          tokens
            .filter((t) => t.kind === 'name' || (t.kind === 'word' && !KEYWORDS.has(t.text.toUpperCase())))
            .map((t) => t.text.toLowerCase()),
        )
      : new Set<string>();
  // And which tables it has named, so a column of one it has not reads
  // after the ones it is actually written against.
  const here = inPlay(tokens, tables);

  const scored = [];
  const once = new Set<string>();
  for (const [order, offer] of held.entries()) {
    const how = fit(offer.token, typed);
    if (how === null || once.has(offer.token)) continue;
    once.add(offer.token);
    // The kind decides first, then - for a word - whether this is the place
    // it is for or only one it is allowed in: `AND` follows a condition and
    // also opens one, and `WHERE` is what follows a table.
    const belongs = offer.kind !== 'word' ? 0 : Math.min([...(offer.where ?? [])].indexOf(place) + 1 || 3, 3);
    const stranger = offer.table && here.size > 0 && !here.has(offer.table) ? 1 : 0;
    const already = written.has(offer.token.replace(/["{}]/g, '').toLowerCase()) ? 1 : 0;
    const band = ORDER[place].indexOf(offer.kind) * 16 + belongs * 4 + stranger * 2 + already;
    // Nothing is typed, so nothing has been asked for by name: this is the
    // list of what belongs here, and what merely could be read as belonging
    // here is noise in it.
    if (!typed && !following && (ORDER[place].indexOf(offer.kind) > 1 || belongs === 3)) continue;
    scored.push({ offer, how, rank: band, order });
  }
  scored.sort((a, b) => a.how - b.how || a.rank - b.rank || a.order - b.order);
  // A name found a letter at a time is the last resort, and only a resort:
  // where something answers properly, the scattered reading of it is noise.
  const best = scored[0]?.how ?? 0;
  const kept = best <= 3 ? scored.filter((one) => one.how < 5) : scored;
  return { ...word, place, offers: kept.slice(0, MOST).map((one) => one.offer) };
}
