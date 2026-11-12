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
 * way out, with the syntax spelt out and the two mistakes a model actually
 * makes named - quoting the brace, and inventing a name nobody declared.
 * Both are refused when the rule is saved, one of them with a parse error
 * pointing at text the author never typed, so neither is left to chance.
 *
 * Pure, so what is handed over can be read without a clipboard.
 */

import type { BindKind, RuleBind } from '../../api/core';
import { braced, KIND_SAID } from './bindText';

/** How each kind is written where it is used, with `NAME` standing in for
 *  the variable's own. A list is the one that is not obvious: the commas are
 *  the console's and the parentheses are the author's, so `IN {Codes}` is a
 *  parse error and `IN ({Codes})` is not. */
const USED: Record<BindKind, string> = {
  text: '<column> = NAME',
  number: '<column> > NAME',
  list: '<column> NOT IN (NAME)',
};

/** One declaration: what it is for, what it is set to, and what it looks
 *  like in the query. */
function said(bind: RuleBind): string {
  const name = braced(bind.name);
  const what = `${KIND_SAID[bind.kind]}, configured as ${bind.value.trim() || 'nothing yet'}`;
  const why = bind.description.trim() ? `${bind.description.trim()} (${what})` : what;
  return `- ${name} — ${why}. Written: ${USED[bind.kind].replace('NAME', name)}`;
}

/** The rules for these braces, which hold whether any are declared or not.
 *  Written here as one block so the wording is read in one place. */
const SYNTAX = `BIND VARIABLES
A bind variable is this rule's name for a value it compares against: one
customer's word for a hire is not the next one's, so the value is named
rather than written into the logic. It is a name in braces - {HireCodes} -
a letter followed by letters, digits or underscores.

How to write one:
- It stands where a VALUE goes, and nowhere else: never for a column, a
  table, a keyword, or a whole condition.
- Never put quotes round it. '{HireCode}' is wrong - the console fills the
  brace in as a literal that is already quoted, so quoting it again gives
  ''HIRE'', which PostgreSQL cannot read and reports against a column
  number in text nobody typed.
- A list fills in as 'A', 'B' - the commas are the console's and the
  parentheses are yours, so write IN ({HireCodes}), not IN {HireCodes}.
- Use ONLY the names listed below, spelt exactly as they are listed. Do not
  invent one, do not rename one, and do not add one for a value you would
  like to be configurable: a brace naming anything else is not a value, and
  the rule is refused when it is saved. If the check needs a value that is
  not listed, write that value into the SQL as an ordinary literal and say
  so in your sentence underneath.`;

/** The whole brief: the server's, and whatever this rule names. */
export function briefFor(schemaPrompt: string, binds: RuleBind[]): string {
  const brief = schemaPrompt.trimEnd();
  if (!brief) return brief;
  const declared = binds.filter((bind) => bind.name.trim());
  const rows = declared.length
    ? ['This rule declares these, and only these:', '', ...declared.map(said)]
    : [
        'This rule declares none at all. Write no braces except {component}:',
        'every value it compares against goes in as an ordinary SQL literal.',
      ];
  return `${brief}\n\n${SYNTAX}\n\n${rows.join('\n')}\n`;
}
