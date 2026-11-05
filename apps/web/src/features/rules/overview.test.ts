/* What the library's landing page says about itself.
 *
 * The thing worth pinning down is that a number and the list it opens are
 * the same set: every count here is the length of a filtered list, so these
 * check the count against `filterRules` run with the filters that number
 * carries. If the two ever part company, somebody clicks "6 awaiting
 * approval" and reads five.
 */

import { describe, expect, it } from 'vitest';

import type { Me } from '../../api/auth';
import type { ComponentPath, Module, Rule } from '../../api/core';
import { filterRules } from './library';
import { bySeverity, counts, coverage, queues, recent } from './overview';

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
  testedAt: '2026-10-01T09:00:00Z',
  testedBy: 'priya',
  testedWorkspaceId: 3,
  testedWorkspaceName: 'Acme UAT',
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
        {
          id: 11,
          name: 'PersonEmail',
          mandatory: false,
          parentId: null,
          workspaceCount: 1,
          ruleCount: 1,
          attributeCount: 3,
          template: null,
        },
      ],
    },
  ],
};
const bo = module_.businessObjects[0]!;
const ENTRIES: ComponentPath[] = bo.components.map((component) => ({ module: module_, businessObject: bo, component }));

const ME: Me = {
  id: 7,
  username: 'priya',
  displayName: 'Priya',
  role: 'analyst',
  theme: null,
  csrfToken: '',
};

/* A small library with one of everything: an approved rule in use, one
 * awaiting approval, this account's own draft, somebody else's draft that
 * has never been tested, and a warning. */
const LIBRARY: Rule[] = [
  RULE,
  rule({ id: 2, status: 'configured', name: 'Email looks like an address', componentId: 11 }),
  rule({ id: 3, status: 'draft', name: 'My draft', testedAt: null, updatedAt: '2026-10-05T09:00:00Z' }),
  rule({
    id: 4,
    status: 'draft',
    name: 'Somebody else’s',
    authorId: 9,
    authorName: 'sam',
    testedAt: null,
    updatedAt: '2026-10-06T09:00:00Z',
  }),
  rule({ id: 5, severity: 'warning', status: 'approved', usage: 0, name: 'Nickname is odd', componentId: 11 }),
];

describe('the library at a glance', () => {
  it('counts the library by standing', () => {
    const got = Object.fromEntries(counts(LIBRARY, ENTRIES).map((c) => [c.id, c.count]));
    expect(got).toEqual({ all: 5, approved: 2, configured: 1, draft: 2 });
  });

  it('counts errors and warnings apart', () => {
    expect(bySeverity(LIBRARY, ENTRIES).map((s) => [s.id, s.count])).toEqual([
      ['error', 4],
      ['warning', 1],
    ]);
  });

  it('gives every number the filters that show exactly what it counted', () => {
    for (const c of [...counts(LIBRARY, ENTRIES), ...bySeverity(LIBRARY, ENTRIES), ...queues(LIBRARY, ENTRIES, ME)]) {
      expect(filterRules(LIBRARY, ENTRIES, c.filters).length, c.id).toBe(c.count);
    }
  });
});

describe('what is waiting on somebody', () => {
  it('names the drafts that are this account’s own', () => {
    const mine = queues(LIBRARY, ENTRIES, ME).find((q) => q.id === 'mine');
    expect(mine?.count).toBe(1);
    expect(filterRules(LIBRARY, ENTRIES, mine!.filters).map((r) => r.id)).toEqual([3]);
  });

  it('counts the rules nobody has ever run', () => {
    expect(queues(LIBRARY, ENTRIES, ME).find((q) => q.id === 'untested')?.count).toBe(2);
  });

  it('asks an administrator to clear the approval queue, and tells everybody else', () => {
    const admin = queues(LIBRARY, ENTRIES, { ...ME, role: 'admin' }).find((q) => q.id === 'configured');
    const analyst = queues(LIBRARY, ENTRIES, ME).find((q) => q.id === 'configured');
    expect(admin?.label).toMatch(/you/i);
    expect(analyst?.label).toBe('Awaiting approval');
    expect(admin?.count).toBe(analyst?.count);
  });

  it('leaves out a queue there is nothing in — an empty queue is not news', () => {
    const settled = [RULE];
    expect(queues(settled, ENTRIES, ME).map((q) => q.id)).toEqual([]);
  });
});

describe('what has been going on', () => {
  it('puts the most recently changed rule first', () => {
    expect(recent(LIBRARY, 3).map((r) => r.id)).toEqual([4, 3, 1]);
  });

  it('weighs what the library is written against, heaviest first', () => {
    expect(coverage(LIBRARY, ENTRIES).map((c) => [c.name, c.count])).toEqual([
      ['PersonName', 3],
      ['PersonEmail', 2],
    ]);
  });

  it('leaves out a built-in rule, which is written against no one component', () => {
    const withCommon = [...LIBRARY, rule({ id: 6, scope: 'common', componentId: null })];
    expect(coverage(withCommon, ENTRIES).reduce((n, c) => n + c.count, 0)).toBe(5);
  });
});
