/* The library as the catalog it is written against.
 *
 * Three hundred rules in one list is three hundred rules in one list,
 * whatever order they are in: somebody who knows the rule they want finds
 * it by name, and somebody who does not is looking for "the rules on
 * PersonName" or "what we check on Worker at all". That is a question about
 * the catalog, and the catalog is a tree - module, business object,
 * component - so the answer is the rules under their own headings.
 *
 * A rule is filed exactly once, where it is written: a rule for every
 * component under Worker is filed at Worker, not copied into each of its
 * components. The broader heading comes before the narrower ones under it,
 * because a rule that runs on everything here is the first thing somebody
 * reading this part of the catalog needs to know about.
 */

import type { ComponentPath, Rule } from '../../api/core';
import { placeOf, type Place } from './library';

export interface RuleGroup {
  /** Stable across renders and unique: the heading's place in the tree. */
  key: string;
  /** The part of the catalog above this heading, dimmed beside it. */
  trail: string;
  /** What the heading says. */
  name: string;
  rules: Rule[];
}

/** The heading a place is filed under, as a trail and a name. */
function heading(at: Place): { key: string; trail: string; name: string } {
  // The trail is what is above the heading, so it never repeats what the
  // heading says: "Core HR › Worker › All of Worker" names Worker twice.
  if (!at.module) return { key: '', trail: '', name: 'Every component' };
  if (!at.object) return { key: at.module, trail: '', name: `All of ${at.module}` };
  if (!at.component) return { key: `${at.module}\u0000${at.object}`, trail: at.module, name: `All of ${at.object}` };
  return {
    key: `${at.module}\u0000${at.object}\u0000${at.component}`,
    trail: `${at.module} › ${at.object}`,
    name: at.component,
  };
}

/* The order of the headings: the whole catalog first, because a rule that
 * runs everywhere runs here too; then each module, its own rules before its
 * objects'; then each object, its own before its components'. The empty
 * string sorts before every name, which is what puts "All of Core HR" above
 * "Core HR › Assignment" without a special case. */
const place = (at: Place): string => `${at.module || '\u0000'}\u0001${at.object}\u0001${at.component}`;

/** The rules under their headings, keeping the order they arrive in inside
 *  each one - which is whatever the table is sorted by, so the two views
 *  never disagree about which rule comes first. */
export function groupRules(rules: Rule[], entries: ComponentPath[]): RuleGroup[] {
  const groups = new Map<string, RuleGroup & { sort: string }>();
  for (const rule of rules) {
    const at = placeOf(rule, entries);
    const head = heading(at);
    const got = groups.get(head.key);
    if (got) got.rules.push(rule);
    else groups.set(head.key, { ...head, rules: [rule], sort: place(at) });
  }
  return [...groups.values()].sort((a, b) => a.sort.localeCompare(b.sort)).map(({ sort: _sort, ...group }) => group);
}
