/* What the library says about itself, for the page it opens on.
 *
 * The library used to open on the first rule of the list, which told the
 * person one arbitrary rule's SQL and nothing about the four hundred behind
 * it. These are the few things worth knowing on arrival: how much of the
 * library is in force, what is waiting on somebody, what has never been
 * proved, what changed lately, and what it is all written against.
 *
 * Every count here is the length of a filtered list rather than a tally of
 * its own, so a number on the overview and the list it opens can never
 * disagree - clicking "6 awaiting approval" shows six rules because the
 * count was those six in the first place.
 *
 * Pure, over the rules the API already returned: the library arrives whole
 * (see `library.ts`), so there is nothing to ask the server for.
 */

import type { Me } from '../../api/auth';
import type { ComponentPath, Rule } from '../../api/core';
import { filterRules, NO_FILTERS, writtenFor, type RuleFilters } from './library';

/** A set of filters written as the one or two fields that differ. */
export type Narrowing = Partial<RuleFilters>;

export const filtersFor = (patch: Narrowing): RuleFilters => ({ ...NO_FILTERS, ...patch });

/** One number on the overview: what it counts, and the list it opens. */
export interface Count {
  id: string;
  label: string;
  count: number;
  /** The same label for more than one of them, where the plural is not the
   *  label with an "s" on it and the line reads as a sentence. */
  plural?: string;
  /** A line under the label, where there is more to say than the label. */
  note?: string;
  /** The status colour, where the number has one. */
  tone?: string;
  filters: RuleFilters;
}

/** One thing somebody has to do something about. Kept off the list when
 *  there is none of it: an empty queue is not news. */
export interface Queue extends Count {
  tone: string;
  note: string;
}

/** The library at a glance: how many rules there are, and how they stand. */
export function counts(rules: Rule[], entries: ComponentPath[]): Count[] {
  const of = (patch: Narrowing) => filterRules(rules, entries, filtersFor(patch)).length;
  return [
    { id: 'all', label: 'Rules', count: rules.length, filters: filtersFor({}) },
    {
      id: 'approved',
      label: 'Approved',
      count: of({ status: 'approved' }),
      tone: 'is-approved',
      filters: filtersFor({ status: 'approved' }),
    },
    {
      id: 'configured',
      label: 'Awaiting approval',
      count: of({ status: 'configured' }),
      tone: 'is-waiting',
      filters: filtersFor({ status: 'configured' }),
    },
    {
      id: 'draft',
      label: 'Draft',
      plural: 'drafts',
      count: of({ status: 'draft' }),
      tone: 'is-draft',
      filters: filtersFor({ status: 'draft' }),
    },
  ];
}

/** What is waiting on somebody, in the order it is worth saying.
 *
 *  An administrator is the one who can clear the approval queue, so it is
 *  put to them as theirs; everybody else is told the same fact without being
 *  asked to act on it. */
export function queues(rules: Rule[], entries: ComponentPath[], me: Me): Queue[] {
  const of = (patch: Narrowing) => filterRules(rules, entries, filtersFor(patch)).length;
  const admin = me.role === 'admin';
  const mine = me.username;
  const all: Queue[] = [
    {
      id: 'configured',
      label: admin ? 'Waiting on you to approve' : 'Awaiting approval',
      note: admin ? 'Tested and ready for a decision' : 'Tested, with an administrator still to approve them',
      count: of({ status: 'configured' }),
      tone: 'is-waiting',
      filters: filtersFor({ status: 'configured' }),
    },
    {
      id: 'mine',
      label: 'Your drafts',
      note: 'Yours to finish — nobody else sees them yet',
      count: of({ status: 'draft', owner: mine }),
      tone: 'is-draft',
      filters: filtersFor({ status: 'draft', owner: mine }),
    },
    {
      id: 'untested',
      label: 'Never tested',
      note: 'Nothing has been proved about them against any rows',
      count: of({ tested: 'never' }),
      tone: 'is-draft',
      filters: filtersFor({ tested: 'never' }),
    },
  ];
  return all.filter((q) => q.count > 0);
}

/** What a finding means, across the library: the split that decides whether a
 *  flagged record loads. */
export function bySeverity(rules: Rule[], entries: ComponentPath[]): Count[] {
  const of = (patch: Narrowing) => filterRules(rules, entries, filtersFor(patch)).length;
  return [
    {
      id: 'error',
      label: 'Error',
      plural: 'errors',
      note: 'left out of the load',
      count: of({ severity: 'error' }),
      tone: 'is-error',
      filters: filtersFor({ severity: 'error' }),
    },
    {
      id: 'warning',
      label: 'Warning',
      plural: 'warnings',
      note: 'loaded and reported',
      count: of({ severity: 'warning' }),
      tone: 'is-warning',
      filters: filtersFor({ severity: 'warning' }),
    },
  ];
}

/** The rules touched most recently, newest first: what has been going on. */
export function recent(rules: Rule[], limit = 6): Rule[] {
  return [...rules].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, limit);
}

/** One thing the library is written against, and how much of it there is. */
export interface Cover {
  name: string;
  count: number;
  filters: RuleFilters;
}

/** Where the rules are written, heaviest first. Built-in rules are written
 *  against no one component - they are generated for each as it runs - so
 *  they are not under any of these names and are counted apart. */
export function coverage(rules: Rule[], entries: ComponentPath[], limit = 6): Cover[] {
  const tally = new Map<string, number>();
  for (const rule of rules) {
    const where = writtenFor(rule, entries);
    if (!where) continue;
    tally.set(where, (tally.get(where) ?? 0) + 1);
  }
  return [...tally]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name, count]) => ({ name, count, filters: filtersFor({ reach: name }) }));
}
