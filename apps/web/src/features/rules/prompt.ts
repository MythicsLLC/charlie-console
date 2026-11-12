/* The brief an author hands to whatever assistant they already use.
 *
 * Most of it is the server's (`RuleSchema.prompt`): what a validation rule
 * has to be, in the same words the built-in assistant is given, and these
 * tables as DDL with every name spelt the way a rule has to spell it. That
 * spelling is the whole point - a rule typed from memory comes back naming
 * `personnumber`, which PostgreSQL folds and the component has not got.
 *
 * The one thing the server cannot say is what this rule, half-written in the
 * box, compares against: a bind variable is declared in the editor and is
 * nowhere else until the rule is saved. So the declarations are added on the
 * way out, and a model told about them writes `{HireCode}` where the value
 * goes rather than writing one customer's word into the logic.
 *
 * Pure, so what is handed over can be read without a clipboard.
 */

import type { RuleBind } from '../../api/core';
import { braced, KIND_SAID } from './bindText';

/** One declaration, said by what it is for rather than by its type alone. */
function said(bind: RuleBind): string {
  const what = `${KIND_SAID[bind.kind]}, configured as ${bind.value.trim() || 'nothing yet'}`;
  return `- ${braced(bind.name)} — ${bind.description.trim() ? `${bind.description.trim()} (${what})` : what}`;
}

/** The values section, which only exists where the rule has values. */
function values(binds: RuleBind[]): string {
  return [
    'VALUES THIS RULE COMPARES AGAINST',
    '---------------------------------',
    'Write each of these as its own name in braces, spelt exactly as below,',
    'wherever the query compares against that value — `= {HireCode}`, or',
    '`IN ({HireCodes})` for a list. Do not write the value itself and do not',
    'put quotes round the braces: the console fills each one in as a SQL',
    'literal, already quoted, before the query is read or run.',
    '',
    ...binds.map(said),
  ].join('\n');
}

/** The whole brief: the server's, and whatever this rule names. */
export function briefFor(schemaPrompt: string, binds: RuleBind[]): string {
  const declared = binds.filter((bind) => bind.name.trim());
  const brief = schemaPrompt.trimEnd();
  if (!brief || !declared.length) return brief;
  return `${brief}\n\n${values(declared)}\n`;
}
