/* Finding a rule, and keeping something sensible selected while looking.
 *
 * The library is searched and filtered in the browser because the API hands
 * it over whole, so these are the rules about what "matches" means - and
 * about what the panel shows when the rule it was showing is filtered away,
 * deleted, or was never there. */

import { describe, expect, it } from 'vitest';

import type { Me } from '../../api/auth';
import type { ComponentPath, Module, Rule } from '../../api/core';
import {
  bulkSaid,
  canApprove,
  canEdit,
  canExport,
  canManage,
  choices,
  copyName,
  named,
  pickedFor,
  filterRules,
  keeps,
  placeOf,
  narrowing,
  PAGE_SIZE,
  keepPageSize,
  keptPageSize,
  pageHolding,
  pageOf,
  pages,
  NO_FILTERS,
  pickedRules,
  pickShown,
  prunePicks,
  narrowPlace,
  places,
  selectionFor,
  shownPicks,
  sortRules,
  sortStart,
  stepped,
  togglePick,
  NEWEST_FIRST,
  type RuleFilters,
} from './library';

const RULE: Rule = {
  id: 1,
  name: 'Person number required',
  description: 'Person number must always be present',
  scope: 'component',
  kind: '',
  componentId: 10,
  businessObjectId: null,
  moduleId: null,
  sql: 'SELECT line_number FROM "PersonName" WHERE "PersonNumber" IS NULL',
  binds: [],
  severity: 'error',
  includeInDat: false,
  reason: '{PersonNumber} is missing',
  generatedBy: 'manual',
  status: 'approved',
  authorId: 7,
  authorName: 'priya',
  reviewedBy: 'admin',
  reviewNote: '',
  testedAt: null,
  testedBy: '',
  testedWorkspaceId: null,
  testedWorkspaceName: '',
  usage: 2,
  updatedAt: '2026-10-01T09:00:00Z',
};

const rule = (over: Partial<Rule>): Rule => ({ ...RULE, ...over });

const module_: Module = {
  id: 1,
  name: 'Core HR',
  businessObjects: [
    {
      id: 5,
      name: 'Worker',
      components: [
        {
          id: 10,
          name: 'PersonName',
          mandatory: true,
          parentId: null,
          workspaceCount: 1,
          ruleCount: 1,
          attributeCount: 4,
          template: null,
        },
      ],
    },
  ],
};
const ENTRIES: ComponentPath[] = [
  {
    module: module_,
    businessObject: module_.businessObjects[0]!,
    component: module_.businessObjects[0]!.components[0]!,
  },
];

describe('searching the library', () => {
  const where = 'PersonName';

  it('looks through the name, the description and the SQL', () => {
    const search = (text: string) => keeps(RULE, where, { ...NO_FILTERS, search: text }, placeOf(RULE, ENTRIES));
    expect(search('person number')).toBe(true);
    expect(search('always be present')).toBe(true);
    // The question an author actually has: which rule was it that read this.
    expect(search('PersonNumber')).toBe(true);
    expect(search('priya')).toBe(true);
    expect(search('PersonName')).toBe(true);
    expect(search('legislation')).toBe(false);
  });

  it('takes the words in any order', () => {
    expect(keeps(RULE, where, { ...NO_FILTERS, search: 'number person' }, placeOf(RULE, ENTRIES))).toBe(true);
    expect(keeps(RULE, where, { ...NO_FILTERS, search: 'number absent' }, placeOf(RULE, ENTRIES))).toBe(false);
  });

  it('narrows by status, severity, place and author', () => {
    expect(keeps(RULE, where, { ...NO_FILTERS, status: 'draft' }, placeOf(RULE, ENTRIES))).toBe(false);
    expect(keeps(RULE, where, { ...NO_FILTERS, status: 'approved' }, placeOf(RULE, ENTRIES))).toBe(true);
    expect(keeps(RULE, where, { ...NO_FILTERS, severity: 'warning' }, placeOf(RULE, ENTRIES))).toBe(false);
    expect(keeps(RULE, where, { ...NO_FILTERS, reach: 'Assignment' }, placeOf(RULE, ENTRIES))).toBe(false);
    expect(keeps(RULE, where, { ...NO_FILTERS, reach: 'PersonName' }, placeOf(RULE, ENTRIES))).toBe(true);
    expect(keeps(RULE, where, { ...NO_FILTERS, owner: 'priya' }, placeOf(RULE, ENTRIES))).toBe(true);
    expect(keeps(RULE, where, { ...NO_FILTERS, owner: 'admin' }, placeOf(RULE, ENTRIES))).toBe(false);
    expect(narrowing({ ...NO_FILTERS, status: 'approved', owner: 'priya' })).toBe(2);
    expect(narrowing({ ...NO_FILTERS, search: 'anything' })).toBe(0);
  });

  it('narrows by whether anything has ever been proved about it', () => {
    const proved = rule({ id: 4, testedAt: '2026-10-02T09:00:00Z' });
    expect(keeps(RULE, where, { ...NO_FILTERS, tested: 'never' }, placeOf(RULE, ENTRIES))).toBe(true);
    expect(keeps(RULE, where, { ...NO_FILTERS, tested: 'yes' }, placeOf(RULE, ENTRIES))).toBe(false);
    expect(keeps(proved, where, { ...NO_FILTERS, tested: 'never' }, placeOf(proved, ENTRIES))).toBe(false);
    expect(keeps(proved, where, { ...NO_FILTERS, tested: 'yes' }, placeOf(proved, ENTRIES))).toBe(true);
    expect(narrowing({ ...NO_FILTERS, tested: 'never' })).toBe(1);
  });

  it('offers only what something is actually filed under', () => {
    const rules = [RULE, rule({ id: 2, authorName: '', componentId: 999 })];
    expect(choices(rules, ENTRIES)).toEqual({ reaches: ['PersonName'], owners: ['priya', 'system'] });
  });

  it('keeps the library in its own order', () => {
    // Nothing of rule 2 says "person", its component included: a rule filed
    // under PersonName matches a search for it, which is the point.
    const rules = [
      RULE,
      rule({ id: 2, name: 'Something else', description: '', sql: '', reason: '', componentId: 999 }),
    ];
    expect(filterRules(rules, ENTRIES, { ...NO_FILTERS, search: 'person' }).map((r) => r.id)).toEqual([1]);
    expect(filterRules(rules, ENTRIES, NO_FILTERS).map((r) => r.id)).toEqual([1, 2]);
  });
});

describe('what the panel shows', () => {
  const shown = [RULE, rule({ id: 2 }), rule({ id: 3 })];

  it('opens on no rule at all, and keeps the chosen one while it is there', () => {
    // Nothing selected is the library's overview, not a blank panel: the
    // page says what is in the library rather than opening whichever rule
    // happened to sort first.
    expect(selectionFor(shown, null)).toBe(null);
    expect(selectionFor(shown, 3)).toBe(3);
  });

  it('goes back to the overview when the chosen rule is deleted or filtered away', () => {
    expect(selectionFor(shown, 99)).toBe(null);
    expect(selectionFor([], 3)).toBe(null);
  });

  it('walks the list with the arrows, and stops at both ends', () => {
    expect(stepped(shown, 1, 1)).toBe(2);
    expect(stepped(shown, 3, 1)).toBe(3);
    expect(stepped(shown, 1, -1)).toBe(1);
    expect(stepped(shown, null, 1)).toBe(1);
    expect(stepped([], 1, 1)).toBe(null);
  });
});

describe('who may change a rule', () => {
  const me = (over: Partial<Me>): Me => ({
    id: 7,
    username: 'priya',
    displayName: 'Priya',
    role: 'analyst',
    theme: null,
    csrfToken: '',
    ...over,
  });

  it('is its author until it is approved, and an administrator always', () => {
    expect(canEdit(me({}), rule({ status: 'draft' }))).toBe(true);
    expect(canEdit(me({}), rule({ status: 'approved' }))).toBe(false);
    expect(canEdit(me({ id: 8 }), rule({ status: 'draft' }))).toBe(false);
    expect(canEdit(me({ role: 'admin' }), rule({ status: 'approved' }))).toBe(true);
  });
});

describe('naming a copy of a rule', () => {
  it('suffixes the original, and numbers a copy the library already has', () => {
    expect(copyName('Person number required', [])).toBe('Person number required (copy)');
    expect(copyName('Person number required', ['Person number required (copy)'])).toBe(
      'Person number required (copy 2)',
    );
    expect(
      copyName('Person number required', [
        'Person number required (copy)',
        'Person number required (copy 2)',
        'Person number required (copy 3)',
      ]),
    ).toBe('Person number required (copy 4)');
  });

  it('copies the original rather than the copy, so the suffix never compounds', () => {
    // A copy of "X (copy)" is "X (copy 2)", not "X (copy) (copy)": the
    // number is what says which copy it is, and the names are what the
    // library is read by.
    expect(copyName('Person number required (copy)', ['Person number required (copy)'])).toBe(
      'Person number required (copy 2)',
    );
    expect(copyName('Person number required (copy 3)', ['Person number required (copy)'])).toBe(
      'Person number required (copy 2)',
    );
  });

  it('keeps the name inside what the API will take, suffix and all', () => {
    const long = 'x'.repeat(200);
    const named = copyName(long, []);
    expect(named.length).toBe(200);
    expect(named.endsWith(' (copy)')).toBe(true);
  });
});

/* Ticking rules to export.
 *
 * Two different things are selected in this library and confusing them would
 * be the bug worth having a test about: one rule is *selected*, which is the
 * one the panel shows, and any number are *picked*, which means "this one
 * goes in the file". Reading a rule does not pick it. */
describe('picking rules for a file', () => {
  const one = rule({ id: 1, name: 'One' });
  const two = rule({ id: 2, name: 'Two' });
  const builtIn = rule({ id: 3, name: 'Built in', scope: 'common' });
  const library = [one, two, builtIn];

  it('ticks and unticks one rule', () => {
    expect([...togglePick(new Set(), 1)]).toEqual([1]);
    expect([...togglePick(new Set([1, 2]), 1)]).toEqual([2]);
  });

  it('has nothing to tick on a built-in rule, which has no text to carry', () => {
    expect(canExport(one)).toBe(true);
    expect(canExport(builtIn)).toBe(false);
    expect([...pickShown(new Set(), library, true)]).toEqual([1, 2]);
    expect(pickedRules(new Set([1, 3]), library)).toEqual([one]);
  });

  it('picks what is shown and no further, because a filter is somebody narrowing on purpose', () => {
    // Only "One" is in front of them; "Two" is filtered away and stays as
    // it was, picked or not.
    expect([...pickShown(new Set([2]), [one], true)].sort()).toEqual([1, 2]);
    expect([...pickShown(new Set([1, 2]), [one], false)]).toEqual([2]);
  });

  it('reads the all-shown tick as on, part-way, or off', () => {
    expect(shownPicks(new Set(), library)).toEqual({ all: false, some: false });
    expect(shownPicks(new Set([1]), library)).toEqual({ all: false, some: true });
    // Every rule that can be exported, which is not every row: the built-in
    // one is never picked and must not hold the tick open.
    expect(shownPicks(new Set([1, 2]), library)).toEqual({ all: true, some: true });
  });

  it('forgets a tick on a rule that is no longer there', () => {
    // The library is refetched under the ticks; a rule somebody deleted is
    // not something to export, and the file must not ask for it.
    expect([...prunePicks(new Set([1, 2, 9]), [one, two])].sort()).toEqual([1, 2]);
  });

  it('hands the picked rules over in the order the library has them', () => {
    expect(pickedRules(new Set([2, 1]), library).map((r) => r.name)).toEqual(['One', 'Two']);
  });
});

/* Doing something to a tickful of rules.
 *
 * The ticks are one set, and the three things they are for do not apply to
 * the same rules: the library's own built-ins are nobody's to delete, a
 * draft is nothing to approve, and a stranger's approved rule is neither.
 * Each button counts what it would really do, which is what these are
 * about - a button that said "Approve 12" and approved 9 would be lying. */
describe('approving and deleting what is ticked', () => {
  const me = (over: Partial<Me>): Me => ({
    id: 7,
    username: 'priya',
    displayName: 'Priya',
    role: 'analyst',
    theme: null,
    csrfToken: '',
    ...over,
  });
  const admin = me({ role: 'admin', id: 1, username: 'admin' });
  const waiting = rule({ id: 1, name: 'Waiting', status: 'configured' });
  const draft = rule({ id: 2, name: 'Draft', status: 'draft' });
  const settled = rule({ id: 3, name: 'Settled', status: 'approved' });
  const builtIn = rule({ id: 4, name: 'Built in', scope: 'common', status: 'configured' });
  const library = [waiting, draft, settled, builtIn];

  it('approves what is waiting for it, and only for an administrator', () => {
    expect(canApprove(admin, waiting)).toBe(true);
    // A draft has never passed a test and nothing runs one on its behalf;
    // an approved rule is already there.
    expect(canApprove(admin, draft)).toBe(false);
    expect(canApprove(admin, settled)).toBe(false);
    // Approval is an administrator's, as the API says again.
    expect(canApprove(me({}), waiting)).toBe(false);
  });

  it('counts the ticked rules each button would really act on', () => {
    const ticked = new Set([1, 2, 3, 4]);
    expect(pickedFor(ticked, library, (r) => canApprove(admin, r)).map((r) => r.name)).toEqual([
      'Waiting',
      // `canApprove` asks exactly what the API asks - an administrator, and
      // a rule waiting for it - so a built-in that was waiting would be in
      // here too. No list ever offers it a tick (`canExport`), which is
      // where built-ins are kept out of all of this.
      'Built in',
    ]);
    // Priya wrote them all, so her own unapproved ones are hers to delete -
    // but not the approved one, and never the built-in.
    expect(pickedFor(ticked, library, (r) => canManage(me({}), r)).map((r) => r.name)).toEqual(['Waiting', 'Draft']);
    expect(pickedFor(ticked, library, (r) => canManage(admin, r)).map((r) => r.name)).toEqual([
      'Waiting',
      'Draft',
      'Settled',
    ]);
  });

  it('names a few rules, and counts the rest', () => {
    expect(named([waiting, draft])).toBe('Waiting, Draft');
    expect(named(library, 2)).toBe('Waiting, Draft and 2 more');
  });

  it('says what was done, and what the library had moved on without', () => {
    expect(bulkSaid({ done: ['Waiting', 'Draft'], skipped: [] }, 'deleted')).toBe('2 rules deleted');
    expect(bulkSaid({ done: ['Waiting'], skipped: [] }, 'approved')).toBe('1 rule approved');
    expect(bulkSaid({ done: ['Waiting'], skipped: [{ name: 'Draft', reason: 'It is a draft.' }] }, 'approved')).toBe(
      '1 rule approved; 1 left alone — Draft: It is a draft.',
    );
    expect(
      bulkSaid(
        {
          done: [],
          skipped: [
            { name: 'Draft', reason: 'It is a draft.' },
            { name: 'Settled', reason: 'It is already approved.' },
          ],
        },
        'approved',
      ),
    ).toBe('Nothing was approved. Draft: It is a draft. (and 1 more)');
  });
});

/* Putting the table in order.
 *
 * Every column answers a question somebody arrives with - which rules has
 * nobody tested, what is this component carrying, what changed this week -
 * and sorting is how the column answers it. What matters is that each column
 * starts the way its question is asked, that nothing with no answer is
 * silently dropped to the bottom, and that two rules which sort the same
 * never swap places between renders. */
describe('the order of the table', () => {
  const LIBRARY: Rule[] = [
    rule({
      id: 1,
      name: 'Beta',
      status: 'approved',
      usage: 0,
      testedAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }),
    rule({ id: 2, name: 'alpha', status: 'draft', usage: 9, testedAt: null, updatedAt: '2026-06-01T00:00:00Z' }),
    rule({
      id: 3,
      name: 'Gamma',
      status: 'configured',
      usage: 4,
      testedAt: '2026-02-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    }),
  ];
  const order = (by: Parameters<typeof sortStart>[0], desc = sortStart(by)) =>
    sortRules(LIBRARY, ENTRIES, { by, desc }).map((r) => r.name);

  it('opens on what changed last, which is what has been going on here', () => {
    expect(sortRules(LIBRARY, ENTRIES, NEWEST_FIRST).map((r) => r.name)).toEqual(['Gamma', 'alpha', 'Beta']);
  });

  it('sorts names without case deciding it', () => {
    // 'alpha' before 'Beta': upper case first would be an ordering nobody
    // reading a list of names has in mind.
    expect(order('name')).toEqual(['alpha', 'Beta', 'Gamma']);
  });

  it('puts what is waiting on somebody over what is settled', () => {
    // Awaiting approval, then draft, then approved: alphabetical by status
    // would lead on "approved", the one state nobody is looking for.
    expect(order('state')).toEqual(['Gamma', 'alpha', 'Beta']);
  });

  it('leads on the rule nobody has ever run, not on a blank', () => {
    // Never tested is the extreme of the question the column asks, so it
    // sorts before every date rather than falling off the end.
    expect(order('tested')).toEqual(['alpha', 'Gamma', 'Beta']);
  });

  it('starts each column the way its own question is asked', () => {
    // Most used and most recent first; a name and a date A-to-Z and
    // oldest-first, because the stale rule is the one being looked for.
    expect([sortStart('recent'), sortStart('usage')]).toEqual([true, true]);
    expect([sortStart('name'), sortStart('tested'), sortStart('state'), sortStart('where')]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(order('usage')).toEqual(['alpha', 'Gamma', 'Beta']);
  });

  it('breaks every tie on the name, so the table never shuffles itself', () => {
    const same = [rule({ id: 1, name: 'Zed' }), rule({ id: 2, name: 'Ash' }), rule({ id: 3, name: 'Mid' })];
    // All three are approved, so `state` separates none of them.
    const by = sortRules(same, ENTRIES, { by: 'state', desc: false }).map((r) => r.name);
    expect(by).toEqual(['Ash', 'Mid', 'Zed']);
    expect(sortRules(same, ENTRIES, { by: 'state', desc: true }).map((r) => r.name)).toEqual(by);
  });

  it('leaves the library it was handed alone', () => {
    const before = LIBRARY.map((r) => r.name);
    sortRules(LIBRARY, ENTRIES, { by: 'name', desc: true });
    expect(LIBRARY.map((r) => r.name)).toEqual(before);
  });
});

/* Finding a rule among three hundred, by where in the catalog it is.
 *
 * One picker of every place at once is a list nobody can find anything in
 * once there are hundreds of components, and it cannot say "everything in
 * Core HR" either. Three questions down the tree can say both. */
describe('narrowing by the catalog', () => {
  const PAYROLL: Module = {
    id: 2,
    name: 'Payroll',
    businessObjects: [
      {
        id: 8,
        name: 'Element',
        components: [
          {
            id: 30,
            name: 'ElementEntryValue',
            mandatory: true,
            parentId: null,
            workspaceCount: 1,
            ruleCount: 1,
            attributeCount: 4,
            template: null,
          },
        ],
      },
    ],
  };
  const WIDER: ComponentPath[] = [
    ...ENTRIES,
    {
      module: PAYROLL,
      businessObject: PAYROLL.businessObjects[0]!,
      component: PAYROLL.businessObjects[0]!.components[0]!,
    },
  ];
  const LIBRARY: Rule[] = [
    rule({ id: 1, name: 'On PersonName', componentId: 10 }),
    rule({ id: 2, name: 'All of Worker', scope: 'business_object', businessObjectId: 5, componentId: null }),
    rule({ id: 3, name: 'All of Core HR', scope: 'module', moduleId: 1, componentId: null }),
    rule({ id: 4, name: 'On ElementEntryValue', componentId: 30 }),
    rule({ id: 5, name: 'Everywhere', scope: 'global', componentId: null }),
  ];
  const left = (f: Partial<RuleFilters>) => filterRules(LIBRARY, WIDER, { ...NO_FILTERS, ...f }).map((r) => r.name);

  it('keeps a module and everything filed under it', () => {
    // Core HR's own rule, its object's, and its component's - because that
    // is the tree the question is asked down. Payroll's goes, and so does
    // the rule written for the whole catalog, which is not filed here.
    expect(left({ module: 'Core HR' })).toEqual(['On PersonName', 'All of Worker', 'All of Core HR']);
  });

  it('narrows again to an object, and again to a component', () => {
    expect(left({ module: 'Core HR', object: 'Worker' })).toEqual(['On PersonName', 'All of Worker']);
    expect(left({ module: 'Core HR', object: 'Worker', reach: 'PersonName' })).toEqual(['On PersonName']);
  });

  it('offers only what the pickers above it leave', () => {
    const all = places(LIBRARY, WIDER, NO_FILTERS);
    expect(all.modules).toEqual(['Core HR', 'Payroll']);
    expect(all.components).toEqual(['ElementEntryValue', 'PersonName']);
    // Inside Core HR there is no Element and no ElementEntryValue to pick:
    // a picker that offered them would offer an empty page.
    const inCore = places(LIBRARY, WIDER, { ...NO_FILTERS, module: 'Core HR' });
    expect(inCore.objects).toEqual(['Worker']);
    expect(inCore.components).toEqual(['PersonName']);
  });

  it('drops what was chosen below whatever has just changed', () => {
    // Core HR › Worker › PersonName, and then somebody picks Payroll: the
    // object and the component under the module they have left narrow
    // nothing, and two pickers disagreeing is an empty page.
    const at: RuleFilters = { ...NO_FILTERS, module: 'Core HR', object: 'Worker', reach: 'PersonName' };
    expect(narrowPlace(at, 'module', 'Payroll')).toMatchObject({ module: 'Payroll', object: '', reach: '' });
    expect(narrowPlace(at, 'object', 'Assignment')).toMatchObject({
      module: 'Core HR',
      object: 'Assignment',
      reach: '',
    });
    // And going the other way changes nothing above it.
    expect(narrowPlace(at, 'reach', 'Address')).toMatchObject({
      module: 'Core HR',
      object: 'Worker',
      reach: 'Address',
    });
  });

  it('counts each of the three as a narrowing of its own', () => {
    expect(narrowing({ ...NO_FILTERS, module: 'Core HR', object: 'Worker' })).toBe(2);
  });

  it('files a rule where it is written, whatever level that is', () => {
    expect(placeOf(LIBRARY[0]!, WIDER)).toEqual({ module: 'Core HR', object: 'Worker', component: 'PersonName' });
    expect(placeOf(LIBRARY[1]!, WIDER)).toEqual({ module: 'Core HR', object: 'Worker', component: '' });
    expect(placeOf(LIBRARY[2]!, WIDER)).toEqual({ module: 'Core HR', object: '', component: '' });
    expect(placeOf(LIBRARY[4]!, WIDER)).toEqual({ module: '', object: '', component: '' });
  });
});

/* One page of a long answer.
 *
 * Five hundred rows in one scroll is a scrollbar with no landmarks in it.
 * What this has to get right is the edge nobody thinks about: somebody
 * standing on page 7 who narrows the search must land on rules, not on an
 * empty table that is technically page 7 of eleven results.
 */
describe('paging the answer', () => {
  const found = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

  it('counts the pages, and always at least one', () => {
    expect(pages(0)).toBe(1);
    expect(pages(1)).toBe(1);
    expect(pages(PAGE_SIZE)).toBe(1);
    expect(pages(PAGE_SIZE + 1)).toBe(2);
    expect(pages(312)).toBe(7);
  });

  it('hands over the page asked for', () => {
    const all = found(120);
    expect(pageOf(all, 1)).toEqual(found(PAGE_SIZE));
    expect(pageOf(all, 2)[0]).toBe(PAGE_SIZE + 1);
    expect(pageOf(all, 3)).toHaveLength(120 - 2 * PAGE_SIZE);
  });

  it('lands on rules rather than on nothing past the end', () => {
    expect(pageOf(found(12), 7)).toEqual(found(12));
    expect(pageOf(found(12), 0)).toEqual(found(12));
    expect(pageOf([], 4)).toEqual([]);
  });

  it('pages at the size asked for', () => {
    expect(pages(120, 25)).toBe(5);
    expect(pageOf(found(120), 2, 25)[0]).toBe(26);
    expect(pageOf(found(120), 1, 200)).toHaveLength(120);
  });

  it('finds the page a row is on at another size', () => {
    expect(pageHolding(101, 25)).toBe(5);
    expect(pageHolding(51, 100)).toBe(1);
    expect(pageHolding(0, 25)).toBe(1);
  });

  it('remembers the size, and only one that is offered', () => {
    localStorage.clear();
    expect(keptPageSize()).toBe(PAGE_SIZE);
    keepPageSize(100);
    expect(keptPageSize()).toBe(100);
    localStorage.setItem('charlie-rules-page-size', '7');
    expect(keptPageSize()).toBe(PAGE_SIZE);
    localStorage.clear();
  });
});
