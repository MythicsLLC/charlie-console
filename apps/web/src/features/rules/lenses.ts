/* The lenses: how the library stands, as the way to move around it.
 *
 * These numbers used to be a screen. The library opened on an overview that
 * filled the half of the page the rule would later take - a bar, a legend,
 * "Worth a look", "Most written against", "Changed lately" - and every one
 * of them was a button that narrowed the list beside it. It said useful
 * things, and it said them in the one place where nobody was working: the
 * moment somebody opened a rule it was gone, and with it the only sight of
 * what was still waiting on them.
 *
 * So the counts are not a screen any more. They are the row of lenses over
 * the table, which is both the standing of the library and the way through
 * it: "Needs approval 5" is a tab, and it is on the page whether or not a
 * rule is open. The screen's other two blocks went the same way - "Changed
 * lately" is the order the table opens in, and "Most written against" is the
 * Where column and the picker over it.
 *
 * A lens owns the three fields that say where a rule is in its life -
 * status and whether it has ever been tested - and nothing else. The finder
 * line beside it owns what a rule is about: the search, the component, the
 * level, the severity, the author. The two compose rather than fight, and a
 * lens's count is taken inside whatever the finder has already narrowed, so
 * "Needs approval 2" under a search for "person" means two.
 *
 * Every count is the length of a filtered list rather than a tally of its
 * own, so a lens and the table it opens can never disagree: pressing
 * "Needs approval 5" shows five rules because the count was those five in
 * the first place.
 *
 * Pure, over the rules the API already returned: the library arrives whole
 * (see `library.ts`), so there is nothing to ask the server for.
 */

import type { Me } from '../../api/auth';
import type { ComponentPath, Rule } from '../../api/core';
import { filterRules, type RuleFilters } from './library';

/** One lens: what it counts, and the part of the filters it sets. */
export interface Lens {
  id: string;
  label: string;
  count: number;
  /** The status colour, where the lens has one. */
  tone?: string;
  /** A fuller sentence for the tab's title, where the label is a shorthand. */
  note: string;
  /** The fields a lens owns, and the only ones it touches. */
  patch: Lifecycle;
}

/** Where a rule is in its life. The lenses set these three and nothing else;
 *  the finder line sets the rest. */
export type Lifecycle = Pick<RuleFilters, 'status' | 'tested'>;

export const NO_LIFECYCLE: Lifecycle = { status: '', tested: '' };

/** Whatever the finder has narrowed to, with the lifecycle taken back out:
 *  the set every lens counts inside. */
export const finderOnly = (filters: RuleFilters): RuleFilters => ({ ...filters, ...NO_LIFECYCLE });

/** The five lenses, counted inside what the finder has already narrowed.
 *
 *  "Needs approval" is put to an administrator as theirs, because they are
 *  the one who can clear it; to everybody else it is the same fact without
 *  the ask. */
export function lenses(rules: Rule[], entries: ComponentPath[], me: Me, filters: RuleFilters): Lens[] {
  const within = finderOnly(filters);
  const of = (patch: Lifecycle) => filterRules(rules, entries, { ...within, ...patch }).length;
  const admin = me.role === 'admin';
  const all: Omit<Lens, 'count'>[] = [
    { id: 'all', label: 'All', note: 'Every rule in the library', patch: NO_LIFECYCLE },
    {
      id: 'configured',
      label: 'Needs approval',
      note: admin ? 'Tested and waiting on you for a decision' : 'Tested, with an administrator still to approve them',
      tone: 'is-waiting',
      patch: { status: 'configured', tested: '' },
    },
    {
      id: 'never',
      label: 'Never tested',
      note: 'Nothing has been proved about them against any rows',
      tone: 'is-draft',
      patch: { status: '', tested: 'never' },
    },
    {
      id: 'draft',
      label: 'Drafts',
      note: 'Still being written — no workspace runs them yet',
      tone: 'is-draft',
      patch: { status: 'draft', tested: '' },
    },
    {
      id: 'approved',
      label: 'Approved',
      note: 'In force: every workspace that uses one runs it',
      tone: 'is-approved',
      patch: { status: 'approved', tested: '' },
    },
  ];
  return all.map((lens) => ({ ...lens, count: of(lens.patch) }));
}

/** Which lens the filters are standing in, by the two fields a lens owns.
 *  Always one of them: "All" is the lens that owns neither. */
export function lensOf(filters: RuleFilters): string {
  if (filters.status === 'configured') return 'configured';
  if (filters.tested === 'never' && !filters.status) return 'never';
  if (filters.status === 'draft') return 'draft';
  if (filters.status === 'approved') return 'approved';
  return 'all';
}
