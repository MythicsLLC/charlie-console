/* A rule's bind variables as text: how one is written in the SQL, and what
 * the query and the declarations say about each other.
 *
 * Here rather than in `BindVariables` beside it because none of it is a
 * component - it is what that editor is for, and what a test can check
 * without a browser to type in. The same split as `sqlText`.
 */

import type { BindKind, RuleBind } from '../../api/core';

/** A bind as it is written in the SQL, beside `{component}`. */
export const braced = (name: string) => `{${name}}`;

/** How a value may be read, in the order the dropdown offers them. */
export const BIND_KINDS: BindKind[] = ['text', 'number', 'list'];

/** What each kind is called where it is chosen. Each says what the value
 *  becomes in the query, because that is the question somebody choosing
 *  between them is asking. */
export const KIND_LABEL: Record<BindKind, string> = {
  text: 'Text',
  number: 'Number',
  list: 'List (comma-separated)',
};

/** What each kind is called where it stands in for a missing description. */
export const KIND_SAID: Record<BindKind, string> = {
  text: 'text',
  number: 'a number',
  list: 'a list',
};

export const PLACEHOLDER: Record<BindKind, string> = {
  text: 'HIRE',
  number: '16',
  list: 'HIRE, REHIRE, ADD_CWK',
};

/** As the server reads them: without case, and with spaces inside the braces
 *  allowed, so what the editor says and what the save says agree. */
const BRACED = /\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}/g;

const named = (sql: string) => Array.from(sql.matchAll(BRACED), (m) => m[1]!);

/** Which declared variables the SQL actually names. One it does not name is
 *  a parameter whose value changes nothing, which is worth saying before
 *  somebody spends an afternoon on it. */
export function unused(sql: string, binds: RuleBind[]): string[] {
  const used = new Set(named(sql).map((name) => name.toLowerCase()));
  return binds.filter((b) => b.name && !used.has(b.name.toLowerCase())).map((b) => b.name);
}

/** Names the SQL writes in braces that are neither the wildcard nor one of
 *  these variables: a typo, and the server refuses the save over it. Said
 *  here first, where it can still be fixed in one keystroke. */
export function undeclared(sql: string, binds: RuleBind[]): string[] {
  const held = new Set([...binds.map((b) => b.name.toLowerCase()), 'component']);
  return [...new Set(named(sql).filter((name) => !held.has(name.toLowerCase())))];
}

/** How many a rule may carry, as the server holds it. */
export const MAX_BINDS = 20;

/** The variables with a row for each name the SQL writes and none of them
 *  is - what "Declare them" opens the dialog on.
 *
 *  The names are already in the query, spelt the way the author spelt them,
 *  and the dialog used to open on the rows that were there and leave them to
 *  be typed again: the one place a name could be mistyped a second time is
 *  the place that exists to stop that. So they arrive written, and what is
 *  left to fill in is what only the author knows - what each is for, and
 *  what it is set to.
 *
 *  Rows already there are kept exactly as they are. An empty one (nothing in
 *  any box) takes a name before another row is added, so the `{` menu's
 *  waiting row is not left behind under the ones this made. A name is added
 *  once however many spellings of its case the query has - the server reads
 *  them without case - and the set stops at what the server will hold. */
export function declaring(binds: RuleBind[], names: string[]): RuleBind[] {
  const out = binds.map((bind) => ({ ...bind }));
  const held = new Set(out.map((bind) => bind.name.trim().toLowerCase()).filter(Boolean));
  for (const name of names) {
    if (held.has(name.toLowerCase())) continue;
    const empty = out.findIndex((b) => !b.name.trim() && !b.description.trim() && !b.value.trim());
    if (empty > -1) out[empty] = { ...out[empty]!, name };
    else if (out.length < MAX_BINDS) out.push({ name, description: '', kind: 'text', value: '' });
    else break;
    held.add(name.toLowerCase());
  }
  return out;
}

/* What a variable may be called. The same rule the server holds
 * (`charlie.services.binds.NAME`), kept here so somebody is told while they
 * are typing the name rather than when a test comes back "did not pass".
 *
 * A name is an identifier because it is written into the query between
 * braces and read back out by a parser: `{Hire Code}` cannot be matched
 * without widening what counts as a brace, and widening it would make
 * `'{a b}'::text[]` - a perfectly good array literal - look like one. So the
 * space is refused, and the name somebody meant is offered instead. */
export const NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const RESERVED = 'component';

/** The name they meant, as one this can carry: runs of anything else become
 *  an underscore, and a leading digit gets a letter in front of it. */
export function usable(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  if (!cleaned) return '';
  return NAME.test(cleaned) ? cleaned : `B${cleaned}`.slice(0, 40);
}

/** What is wrong with the name on row `at`, in the author's words, or "".
 *
 *  A row nobody has named yet is not wrong, it is unfinished: saying so
 *  would put an error under every freshly added row. */
export function nameProblem(binds: RuleBind[], at: number): string {
  const name = (binds[at]?.name ?? '').trim();
  if (!name) return '';
  if (name.toLowerCase() === RESERVED) {
    return `{${name}} is the table the rule runs against, so it cannot be a value.`;
  }
  if (!NAME.test(name)) {
    return name.length > 40
      ? 'A name is at most 40 characters.'
      : 'A name starts with a letter and holds letters, digits and underscores — no spaces.';
  }
  // Only against the rows above it: of two rows with one name the second is
  // the one that is wrong, and "there is already a variable called this"
  // has to be true where it is said.
  const twice = binds.slice(0, at).some((b) => b.name.trim().toLowerCase() === name.toLowerCase());
  return twice ? `There is already a variable called ${name}.` : '';
}

/** Whether the rule can be saved at all: the server refuses any of these,
 *  so the editor says so rather than sending a request that cannot land. */
export function bindsProblem(binds: RuleBind[]): string {
  for (let at = 0; at < binds.length; at += 1) {
    const wrong = nameProblem(binds, at);
    if (wrong) return `Bind variable ${at + 1}: ${wrong}`;
  }
  return '';
}
