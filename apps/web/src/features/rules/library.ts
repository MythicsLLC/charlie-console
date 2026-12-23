/* Finding a rule in a library of hundreds: what the search box looks at, and
 * what the filters narrow.
 *
 * All of it is done here, over the rules the API already returned, because
 * `GET /api/rules` returns the library whole - there is no server-side
 * search or page to ask for. If one is ever added this is the one place that
 * has to move.
 *
 * Pure, so what "matches" means can be checked without rendering anything.
 */

import type { Me } from '../../api/auth';
import type { ComponentPath, Rule, RuleBulkResult, RuleScope, RuleSeverity, RuleStatus } from '../../api/core';
import { plural } from '../../lib/format';
import { reachLabel, reachOf } from './reach';

/** What a rule's status looks like at a glance: approved is settled,
 *  awaiting approval is waiting on somebody, a draft is nobody else's
 *  business yet. The words and the colour are said once, here, because the
 *  list and the rule beside it have to agree about them. */
export const STATE: Record<RuleStatus, { label: string; tone: string }> = {
  draft: { label: 'Draft', tone: 'is-draft' },
  configured: { label: 'Awaiting approval', tone: 'is-waiting' },
  approved: { label: 'Approved', tone: 'is-approved' },
};

export interface RuleFilters {
  /** Free text, matched against everything in `haystack`. */
  search: string;
  status: RuleStatus | '';
  severity: RuleSeverity | '';
  /* Where in the catalog a rule is filed, as three questions rather than
     one. There are three hundred rules over a catalog of modules, business
     objects and components, and one picker of every place at once is a list
     nobody can find anything in - and cannot say "everything in Core HR"
     either. So: the module, the business object within it, the component
     within that, each narrowing the next. */
  module: string;
  object: string;
  /** The component, by the name the catalog gives it. */
  reach: string;
  /* How wide a rule is written, as against where it is filed.
   *
   * A rule offered against one component may have been written for that
   * component, or for every component of its business object, or of its
   * module, or for every component there is. The last three are the generic
   * ones - the checks that are nobody's component in particular - and
   * "which of these are generic" is a question somebody attaching rules
   * actually asks: a generic rule is one they will meet again on the next
   * component, and one they did not have to write. */
  level: RuleScope | '';
  /** Who wrote it. */
  owner: string;
  /** Whether a test has ever passed against it. "Awaiting approval" and
   *  "Approved" say nothing about that, and a rule nobody has run is the one
   *  worth finding. */
  tested: '' | 'never' | 'yes';
}

export const NO_FILTERS: RuleFilters = {
  search: '',
  status: '',
  severity: '',
  module: '',
  object: '',
  reach: '',
  level: '',
  owner: '',
  tested: '',
};

/** How many of the filters are narrowing anything, for the button's count. */
export const narrowing = (f: RuleFilters): number =>
  [f.status, f.severity, f.module, f.object, f.reach, f.level, f.owner, f.tested].filter(Boolean).length;

/* ------------------------------------------------------------- the pages

   A library of four hundred rules is read a page at a time, fifty rows
   to begin with.

   Not because the browser cannot lay out four hundred rows - it can - but
   because a scroll with no landmarks in it is a scroll nobody can say where
   they are in. Fifty is a screen and a bit: enough that paging is rare,
   few enough that "the third one down" means something, and the count
   beside it ("51-100 of 312") is the thing a wall of rows never said.

   Here rather than in the table so what page somebody is on, and how many
   there are, can be checked without rendering anything. */

export const PAGE_SIZE = 50;

/** The sizes somebody may read it at instead: fewer for a small screen,
 *  more for ticking or scanning a whole module in one go. */
export const PAGE_SIZES = [25, 50, 100, 200] as const;

const SIZE_KEY = 'charlie-rules-page-size';

/** The size this browser last chose. Only one that is still offered counts:
 *  a kept value from an older list, or an edited one, is the default. */
export function keptPageSize(): number {
  try {
    const kept = Number(localStorage.getItem(SIZE_KEY));
    return PAGE_SIZES.find((n) => n === kept) ?? PAGE_SIZE;
  } catch {
    return PAGE_SIZE;
  }
}

export function keepPageSize(size: number): void {
  try {
    localStorage.setItem(SIZE_KEY, String(size));
  } catch {
    /* this browser only, and a table that forgets its size still works */
  }
}

/** How many pages a result of this size takes. Always at least one: a page
 *  of no rules is still the page somebody is standing on. */
export const pages = (found: number, size: number = PAGE_SIZE): number => Math.max(1, Math.ceil(found / size));

/** The rules on one page, counted from 1. A page past the end gives the last
 *  one, because narrowing a search under somebody standing on page 7 must
 *  land them on rules rather than on nothing. */
export function pageOf<T>(found: T[], page: number, size: number = PAGE_SIZE): T[] {
  const at = Math.min(Math.max(page, 1), pages(found.length, size));
  return found.slice((at - 1) * size, at * size);
}

/** The page that holds a row, counted from 1 like the rows are. Changing
 *  the size goes here and not back to page 1, so the rules somebody was
 *  reading are still among the ones in front of them. */
export const pageHolding = (row: number, size: number): number => Math.floor((Math.max(row, 1) - 1) / size) + 1;

/** What a rule is written for, as the lists and the search read it: the
 *  component, business object or module the catalog names. */
export function writtenFor(rule: Rule, entries: ComponentPath[]): string {
  return reachLabel(reachOf(rule), entries)?.name ?? '';
}

/* Where a rule is filed in the catalog.
 *
 * A rule is written for one component, or for every component under a
 * business object, or under a module, or for every component there is. So
 * the deeper two are empty on a broader rule, and all three are empty on a
 * rule written for the whole catalog - which is what makes a filter on the
 * module a filter on everything under it, and the grouping a tree. */
export interface Place {
  module: string;
  object: string;
  component: string;
}

export const NOWHERE: Place = { module: '', object: '', component: '' };

export function placeOf(rule: Rule, entries: ComponentPath[]): Place {
  if (rule.scope === 'global') return NOWHERE;
  if (rule.scope === 'module') {
    const at = entries.find((e) => e.module.id === rule.moduleId);
    return at ? { module: at.module.name, object: '', component: '' } : NOWHERE;
  }
  if (rule.scope === 'business_object') {
    const at = entries.find((e) => e.businessObject.id === rule.businessObjectId);
    return at ? { module: at.module.name, object: at.businessObject.name, component: '' } : NOWHERE;
  }
  const at = entries.find((e) => e.component.id === rule.componentId);
  return at ? { module: at.module.name, object: at.businessObject.name, component: at.component.name } : NOWHERE;
}

/** Everything the search box looks through for one rule. The SQL is in here
 *  on purpose: "which rule was it that read ref_lookup" is the question an
 *  author actually has, and the name rarely answers it. */
export function haystack(rule: Rule, where: string): string {
  return [rule.name, rule.description, rule.sql, rule.reason, rule.authorName, where].join('\n').toLowerCase();
}

/** Whether a rule survives the filters, with `where` and `at` worked out. */
export function keeps(rule: Rule, where: string, f: RuleFilters, at: Place): boolean {
  if (f.status && rule.status !== f.status) return false;
  if (f.severity && rule.severity !== f.severity) return false;
  // Each of the three narrows to a part of the catalog and everything under
  // it: the module keeps that module's rules and its objects' and
  // components' too, because that is the tree the question is asked down.
  if (f.module && at.module !== f.module) return false;
  if (f.object && at.object !== f.object) return false;
  if (f.reach && at.component !== f.reach) return false;
  if (f.level && rule.scope !== f.level) return false;
  if (f.owner && (rule.authorName || 'system') !== f.owner) return false;
  if (f.tested === 'never' && rule.testedAt) return false;
  if (f.tested === 'yes' && !rule.testedAt) return false;
  const wanted = f.search.trim().toLowerCase();
  if (!wanted) return true;
  // Every word, anywhere: "person draft" finds the draft about person
  // numbers without anybody having to type them in the right order.
  const hay = haystack(rule, where);
  return wanted.split(/\s+/).every((word) => hay.includes(word));
}

/** The rules a search and a set of filters leave, in the library's own order. */
export function filterRules(rules: Rule[], entries: ComponentPath[], f: RuleFilters): Rule[] {
  return rules.filter((rule) => keeps(rule, writtenFor(rule, entries), f, placeOf(rule, entries)));
}

/** What the filter panel can offer, taken from the rules themselves so it
 *  never offers something nothing is filed under. */
export function choices(rules: Rule[], entries: ComponentPath[]): { reaches: string[]; owners: string[] } {
  const reaches = new Set<string>();
  const owners = new Set<string>();
  for (const rule of rules) {
    const where = writtenFor(rule, entries);
    if (where) reaches.add(where);
    owners.add(rule.authorName || 'system');
  }
  return { reaches: [...reaches].sort(), owners: [...owners].sort() };
}

/** The three catalog pickers, each offering only what the ones above it
 *  leave. Taken from the rules and not from the catalog, so a picker never
 *  offers a component that would empty the page - with three hundred rules
 *  over a catalog of hundreds of components, most of the catalog has no
 *  rule on it and has no business being in the list. */
export function places(rules: Rule[], entries: ComponentPath[], f: RuleFilters) {
  const modules = new Set<string>();
  const objects = new Set<string>();
  const components = new Set<string>();
  for (const rule of rules) {
    const at = placeOf(rule, entries);
    if (at.module) modules.add(at.module);
    if (f.module && at.module !== f.module) continue;
    if (at.object) objects.add(at.object);
    if (f.object && at.object !== f.object) continue;
    if (at.component) components.add(at.component);
  }
  const sorted = (set: Set<string>) => [...set].sort((a, b) => a.localeCompare(b));
  return { modules: sorted(modules), objects: sorted(objects), components: sorted(components) };
}

/** Choosing higher up the tree drops what was chosen below it, because a
 *  component of the module somebody has just left is not a narrowing of
 *  anything - it is an empty page with two pickers disagreeing. */
export function narrowPlace(f: RuleFilters, level: 'module' | 'object' | 'reach', value: string): RuleFilters {
  if (level === 'module') return { ...f, module: value, object: '', reach: '' };
  if (level === 'object') return { ...f, object: value, reach: '' };
  return { ...f, reach: value };
}

/* Naming a copy of a rule.
 *
 * Cloning is how a rule for one customer's codes becomes a rule for the
 * next one's: the query is the work, and the thing that changes is a bind
 * variable and a name. What it must not do is leave two rules with one name
 * between them - the list is read by name, and a copy nobody can tell from
 * its original is worse than no copy.
 */

/** The "(copy)" or "(copy 3)" a previous copy already carries. */
const COPIED = /\s*\(copy(?: \d+)?\)$/;

/** What to call a copy of `name`, given the names the library already has.
 *  A copy of a copy is numbered rather than suffixed again: "X (copy) (copy)
 *  (copy)" says nothing that "X (copy 3)" does not. */
export function copyName(name: string, taken: string[]): string {
  const stem = name.replace(COPIED, '').trim() || name.trim();
  const used = new Set(taken);
  // 200 characters is all the API will take for a name, and the suffix is
  // the part that has to survive the cut: it is what says this is a copy.
  const fit = (suffix: string) => `${stem.slice(0, 200 - suffix.length)}${suffix}`;
  let next = fit(' (copy)');
  for (let n = 2; used.has(next); n += 1) next = fit(` (copy ${n})`);
  return next;
}

/** Which rule the panel shows: the chosen one, while it is still in front of
 *  the person, and otherwise none.
 *
 *  None is a place of its own - the library's overview - rather than a blank
 *  panel, so nothing is selected on arrival and nothing is selected again
 *  when the chosen rule is deleted or filtered away. It used to fall through
 *  to the first rule of the list, which opened the library on whichever rule
 *  happened to sort first: a stranger's draft, read as though it were where
 *  the page meant to start. */
export function selectionFor(shown: Rule[], chosen: number | null): number | null {
  if (chosen !== null && shown.some((r) => r.id === chosen)) return chosen;
  return null;
}

/** The one before or after the selected rule, for the arrow keys. */
export function stepped(shown: Rule[], chosen: number | null, by: number): number | null {
  if (!shown.length) return null;
  const at = shown.findIndex((r) => r.id === chosen);
  const next = at === -1 ? 0 : Math.min(shown.length - 1, Math.max(0, at + by));
  return shown[next]?.id ?? null;
}

/** Whether this account may change this rule. Authors manage their own until
 *  it is approved; administrators manage any. The API says the same thing
 *  again, independently. */
export function canEdit(me: Me, rule: Rule): boolean {
  if (me.role === 'admin') return true;
  return rule.authorId === me.id && rule.status !== 'approved';
}

/** Whether this account may edit or delete this rule from the library. A
 *  built-in rule is generated per component as it runs, so there is nothing
 *  of it to change or remove - whatever the account is. */
export function canManage(me: Me, rule: Rule): boolean {
  return canEdit(me, rule) && rule.scope === 'component';
}

/** Whether there is one query here to copy. A built-in rule's is written
 *  per component as it runs, so there is nothing to take. */
export function canClone(rule: Rule): boolean {
  return rule.scope !== 'common';
}

/** Whether there is anything of this rule to put in a file. A built-in
 *  rule's SQL is generated per component from that component's own shape, so
 *  there is no rule text to carry - and every console builds its own. The
 *  API refuses one by name; the list simply does not offer it a tick. */
export function canExport(rule: Rule): boolean {
  return rule.scope !== 'common';
}

/* Ticking rules to export.
 *
 * Two different things are selected in this library and they must not be
 * confused. One rule is *selected*: it is the one the panel shows, the one
 * the arrows move, and there is exactly one of it. Any number of rules can
 * be *picked*: a tick in the row, which means "this one goes in the file"
 * and nothing else. Reading a rule does not pick it, and picking one does
 * not open it.
 *
 * Kept as ids rather than rules, because the library behind them is
 * refetched: a tick has to survive the list arriving again.
 */

/** With `id` picked, or without it. */
export function togglePick(picked: ReadonlySet<number>, id: number): Set<number> {
  const next = new Set(picked);
  if (!next.delete(id)) next.add(id);
  return next;
}

/** Every rule the search and filters currently leave that can go in a file,
 *  added to what is already picked - or all of them taken away again.
 *
 *  Only what is shown: "all" means the fifty rules in front of somebody, not
 *  the four hundred a filter is hiding. Ticks on rules that are filtered
 *  away are left alone either way, because narrowing the list is not
 *  changing somebody's mind about them. */
export function pickShown(picked: ReadonlySet<number>, shown: Rule[], on: boolean): Set<number> {
  const next = new Set(picked);
  for (const rule of shown.filter(canExport)) {
    if (on) next.add(rule.id);
    else next.delete(rule.id);
  }
  return next;
}

/** The ticks that still mean something: a rule deleted, or one that has
 *  become a built-in, is not something to export. */
export function prunePicks(picked: ReadonlySet<number>, rules: Rule[]): Set<number> {
  const live = new Set(rules.filter(canExport).map((r) => r.id));
  return new Set([...picked].filter((id) => live.has(id)));
}

/** How the "all shown" tick reads: on when every exportable row is picked,
 *  part-way when some are. */
export function shownPicks(picked: ReadonlySet<number>, shown: Rule[]): { all: boolean; some: boolean } {
  const exportable = shown.filter(canExport);
  const ticked = exportable.filter((r) => picked.has(r.id)).length;
  return { all: ticked > 0 && ticked === exportable.length, some: ticked > 0 };
}

/** The picked rules in the library's own order, which is the order the file
 *  carries them in and the order the count is about. */
export function pickedRules(picked: ReadonlySet<number>, rules: Rule[]): Rule[] {
  return rules.filter((rule) => picked.has(rule.id) && canExport(rule));
}

/* Doing something to the ticked rules.
 *
 * A tick means "this one", and three things can now be done with a set of
 * them: put them in a file, approve them, delete them. Which of the three a
 * particular rule is up for is not the same question - a draft cannot be
 * approved, somebody else's rule cannot be deleted - so each button counts
 * the rules it would actually act on and says that number. A button that
 * said "Approve 12" and approved 9 would be a button that lied.
 */

/** Whether this account could approve this rule from a tick. Only an
 *  administrator, and only a rule that is waiting for it: a draft has never
 *  passed a test, and nothing here runs one on its behalf. The API says the
 *  same thing again, and names back anything it would not do. */
export function canApprove(me: Me, rule: Rule): boolean {
  return me.role === 'admin' && rule.status === 'configured';
}

/** The ticked rules a bulk action would really touch, in the library's own
 *  order - which is the order the console lists them back in. */
export function pickedFor(picked: ReadonlySet<number>, rules: Rule[], can: (rule: Rule) => boolean): Rule[] {
  return rules.filter((rule) => picked.has(rule.id) && can(rule));
}

/** A few names, for a sentence about a set of rules: all of them while they
 *  can be read, and a count for the rest. Eleven names in a toast is not a
 *  list, it is a wall. */
export function named(rules: Rule[], most = 4): string {
  const names = rules.map((rule) => rule.name);
  if (names.length <= most) return names.join(', ');
  return `${names.slice(0, most).join(', ')} and ${names.length - most} more`;
}

/** What to say when the server has done what it could.
 *
 *  The buttons only offer rules this account can act on, so a skip here is
 *  the library having moved while the ticks sat on screen - somebody else
 *  approved it, or deleted it. Rare, and exactly the case worth a sentence:
 *  the first one by name and reason, because that is the one somebody would
 *  otherwise go looking for. */
export function bulkSaid(result: RuleBulkResult, verb: 'approved' | 'deleted'): string {
  const { done, skipped } = result;
  const first = skipped[0];
  if (!first) return `${plural(done.length, 'rule')} ${verb}`;
  const rest = skipped.length > 1 ? ` (and ${skipped.length - 1} more)` : '';
  const left = `${first.name}: ${first.reason}${rest}`;
  if (!done.length) return `Nothing was ${verb}. ${left}`;
  return `${plural(done.length, 'rule')} ${verb}; ${skipped.length} left alone — ${left}`;
}

/* ------------------------------------------------------------- the order

   The library is a table now, and a table whose columns cannot be sorted is
   a list with lines drawn on it. Six of the seven columns answer a question
   somebody actually arrives with - which rules has nobody tested, which
   component carries the most, what changed this week - and sorting is how a
   column answers it.

   Here rather than in the table so what "in order" means can be checked
   without rendering anything, and so the table and the keyboard that walks
   it are reading one list. */

/** What a column sorts by. `recent` is not a column: it is the order the
 *  library arrives in, newest first, which is what "what has been going on"
 *  looks like and so what the table opens on. */
export type RuleSortKey = 'recent' | 'name' | 'where' | 'state' | 'tested' | 'usage';

export interface RuleOrder {
  by: RuleSortKey;
  /** Largest, latest or last first. Each column starts the way it is most
   *  often wanted (`sortStart`), not all the same way. */
  desc: boolean;
}

export const NEWEST_FIRST: RuleOrder = { by: 'recent', desc: true };

/* How much of somebody's attention a rule is asking for, which is what
   sorting by state is for: one waiting on a decision first, then one still
   being written, then the settled ones. Alphabetical by status would put
   "approved" first, which is the one state nobody is looking for. */
const WANTS: Record<RuleStatus, number> = { configured: 0, draft: 1, approved: 2 };

/** Which way a column goes when it is first clicked: the way the question
 *  behind it is asked. "Last tested" is wanted oldest-first, because the
 *  rule nobody has run in a year is the one worth finding; a name is wanted
 *  A to Z. */
export const sortStart = (by: RuleSortKey): boolean => by === 'recent' || by === 'usage';

/** The rules in the order a column asks for, with the name breaking every
 *  tie so the table never shuffles rules that sort the same. */
export function sortRules(rules: Rule[], entries: ComponentPath[], order: RuleOrder): Rule[] {
  const name = (r: Rule) => r.name.toLowerCase();
  const of = (rule: Rule): number | string => {
    switch (order.by) {
      case 'recent':
        return Date.parse(rule.updatedAt) || 0;
      case 'where':
        return writtenFor(rule, entries).toLowerCase();
      case 'state':
        return WANTS[rule.status];
      // Never tested sorts before every date, because it is the extreme of
      // the question the column asks and not a missing answer to it.
      case 'tested':
        return rule.testedAt ? Date.parse(rule.testedAt) : 0;
      case 'usage':
        return rule.usage;
      case 'name':
        return name(rule);
    }
  };
  const sign = order.desc ? -1 : 1;
  return [...rules].sort((a, b) => {
    const x = of(a);
    const y = of(b);
    if (x < y) return -sign;
    if (x > y) return sign;
    return name(a).localeCompare(name(b));
  });
}
