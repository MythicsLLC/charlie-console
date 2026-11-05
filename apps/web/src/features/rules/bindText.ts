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
