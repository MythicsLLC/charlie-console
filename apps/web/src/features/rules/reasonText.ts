/* The names a reason may fill in, and the one being typed into it.
 *
 * A reason is a sentence with `{PersonName.PersonNumber}` in it, and that
 * brace is filled in with the record's own value when the run writes the
 * finding. Which names may be written there is not a matter of taste: the
 * run has in hand exactly what the rule's SELECT returned for the flagged
 * record, so a reason naming anything else renders as `?` - and the library
 * refuses it on the way in rather than letting it be discovered three weeks
 * later (`charlie.services.reasons`).
 *
 * So the offer is the query's own output columns, not the component's. The
 * two are different the moment a rule selects three columns out of ninety,
 * which is every rule: a list of ninety is a list nobody reads, and eighty
 * seven of them would be refused if taken.
 *
 * Pure, and separate from the box that shows them, so what is offered can be
 * checked without typing into anything.
 */

import type { SchemaColumn } from '../../api/runs';
import { fit } from './suggest';

/** One name the reason can put in: what goes in, and what it holds. */
export interface ReasonOffer {
  /** `{PersonName.PersonNumber}` - braces and all, because the braces are
   *  the token's and taking the offer must not leave a stray one. */
  token: string;
  /** The column itself, for the list to read down. */
  name: string;
  /** What it holds, beside the name. */
  said: string;
}

/** The `{...` standing in front of the caret: where it starts, where the
 *  caret is, and what has been typed since the brace. */
export interface Typed {
  from: number;
  to: number;
  text: string;
}

/** How many to offer. The box is three lines tall and the list is read. */
export const MOST = 8;

/** The brace the caret is inside, or null where it is not inside one.
 *
 *  Read backwards from the caret to the nearest `{`. A `}` or a line end
 *  before it closes the question: the caret is in the sentence, not in a
 *  name, and the sentence is what this box is mostly full of. */
export function typedAt(text: string, at: number): Typed | null {
  for (let i = at - 1; i >= 0; i -= 1) {
    const char = text[i]!;
    if (char === '{') return { from: i, to: at, text: text.slice(i + 1, at) };
    if (char === '}' || char === '\n') return null;
  }
  return null;
}

/** What a column is, in the words somebody choosing by it reads. */
function says(column: SchemaColumn): string {
  const note = column.note.trim();
  if (note) return note;
  return column.key ? `${column.type} · user key` : column.type;
}

/** The staging table among the tables a rule here may read: the rows being
 *  validated, which is the one table a reason can name. */
export function stagingOf(tables: readonly { name: string; columns: SchemaColumn[] }[], name: string) {
  return tables.find((table) => table.name === name) ?? tables[0];
}

/** The names this reason may fill in, ranked against what has been typed.
 *
 *  `returned` is what the SELECT returns, as the server read it off the
 *  query. Empty means the query does not say - a `SELECT *`, or a column
 *  built in a subquery - and there the server has no opinion either, so the
 *  component's own attributes are offered rather than nothing at all.
 */
export function offersFor(
  returned: readonly string[],
  columns: readonly SchemaColumn[],
  table: string,
  typed: string,
): ReasonOffer[] {
  // Only what a reason can name: the bookkeeping columns are the console's,
  // not the record's, and the finding already says which line it is.
  const named = columns.filter((column) => column.attribute);
  const wanted = returned.length
    ? named.filter((column) => returned.some((out) => out.toLowerCase() === column.name.toLowerCase()))
    : named;
  const want = typed.trim().toLowerCase();
  const scored: { offer: ReasonOffer; how: number; at: number }[] = [];
  wanted.forEach((column, at) => {
    const token = table ? `{${table}.${column.name}}` : `{${column.name}}`;
    // Against the column alone, unless the table was typed too. The token
    // carries the table's name, and every column of the table carries the
    // same one: ranking by it would answer `name` with `PersonNumber` as
    // readily as with `LastName`, because `PersonName` is in both.
    const how = want.includes('.') ? fit(token, want) : fit(column.name, want);
    if (how === null) return;
    scored.push({ offer: { token, name: column.name, said: says(column) }, how, at });
  });
  scored.sort((a, b) => a.how - b.how || a.at - b.at);
  return scored.slice(0, MOST).map((one) => one.offer);
}
