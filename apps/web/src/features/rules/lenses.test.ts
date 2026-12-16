/* The lenses: the library's standing, used as the way through it.
 *
 * Two things have to hold, and the overview screen these replaced had to
 * hold neither. A lens's count must be the length of the list it opens, so
 * pressing "Needs approval 5" can never show four rules or six. And a lens
 * must compose with the finder beside it rather than cancel it: the lens
 * owns where a rule is in its life, the finder owns what it is about, and
 * narrowing by one must leave the other standing.
 */

import { describe, expect, it } from 'vitest';

import type { Me } from '../../api/auth';
import type { ComponentPath, Module, Rule } from '../../api/core';
import { filterRules, NO_FILTERS } from './library';
import { finderOnly, lenses, lensOf, NO_LIFECYCLE } from './lenses';

const BASE: Rule = {
  id: 1,
  name: 'Person number required',
  description: 'Person number must always be present',
  scope: 'component',
  kind: '',
  componentId: 10,
  businessObjectId: null,
  moduleId: null,
  sql: 'SELECT 1',
  binds: [],
  severity: 'error',
  includeInDat: false,
  reason: '',
  generatedBy: 'manual',
  status: 'approved',
  authorId: 7,
  authorName: 'priya',
  reviewedBy: '',
  reviewNote: '',
  testedAt: '2026-10-01T00:00:00Z',
  testedBy: 'priya',
  testedWorkspaceId: null,
  testedWorkspaceName: '',
  usage: 0,
  updatedAt: '2026-10-01T09:00:00Z',
};
const rule = (over: Partial<Rule>): Rule => ({ ...BASE, ...over });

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
          name: 'WorkTerms',
          mandatory: false,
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
const bo = module_.businessObjects[0]!;
const ENTRIES: ComponentPath[] = bo.components.map((component) => ({ module: module_, businessObject: bo, component }));

const ME: Me = { id: 7, username: 'priya', displayName: 'Priya', role: 'analyst', theme: null, csrfToken: '' };
const ADMIN: Me = { ...ME, id: 1, username: 'admin', role: 'admin' };

/* Two on PersonName and two on WorkTerms, in every state there is, with one
 * of them never tested. */
const LIBRARY: Rule[] = [
  rule({ id: 1, name: 'A', status: 'approved', componentId: 10 }),
  rule({ id: 2, name: 'B', status: 'configured', componentId: 10 }),
  rule({ id: 3, name: 'C', status: 'draft', componentId: 11, testedAt: null }),
  rule({ id: 4, name: 'D', status: 'configured', componentId: 11 }),
];

const by = (me: Me, filters = NO_FILTERS) =>
  Object.fromEntries(lenses(LIBRARY, ENTRIES, me, filters).map((l) => [l.id, l.count]));

describe('the lenses over the table', () => {
  it('counts the whole library when nothing else is narrowing it', () => {
    expect(by(ME)).toEqual({ all: 4, configured: 2, never: 1, draft: 1, approved: 1 });
  });

  it('counts what it opens, down to the rule', () => {
    // The promise the number makes: pressing it shows exactly this many.
    for (const lens of lenses(LIBRARY, ENTRIES, ME, NO_FILTERS)) {
      expect(filterRules(LIBRARY, ENTRIES, { ...NO_FILTERS, ...lens.patch }).length).toBe(lens.count);
    }
  });

  it('counts inside what the finder has already narrowed', () => {
    // Searching for the component and then reading the lenses: two rules on
    // WorkTerms, one of them waiting and one of them a never-tested draft.
    const onWorkTerms = { ...NO_FILTERS, reach: 'WorkTerms' };
    expect(by(ME, onWorkTerms)).toEqual({ all: 2, configured: 1, never: 1, draft: 1, approved: 0 });
  });

  it('counts the same whichever lens is standing, so the row does not move under a click', () => {
    // The counts are taken with the lifecycle lifted out, so choosing
    // "Drafts" does not leave every other lens reading 0.
    expect(by(ME, { ...NO_FILTERS, status: 'draft' })).toEqual(by(ME));
  });

  it('is a tab even where there is none of it', () => {
    // "Needs approval 0" is the answer somebody wanted, so it is still a
    // tab rather than being dropped off the row.
    const empty = [rule({ id: 1, status: 'approved' })];
    expect(lenses(empty, ENTRIES, ME, NO_FILTERS).map((l) => l.id)).toEqual([
      'all',
      'configured',
      'never',
      'draft',
      'approved',
    ]);
  });

  it('puts the approval queue to an administrator as theirs', () => {
    const note = (me: Me) => lenses(LIBRARY, ENTRIES, me, NO_FILTERS).find((l) => l.id === 'configured')?.note;
    expect(note(ADMIN)).toContain('waiting on you');
    expect(note(ME)).not.toContain('waiting on you');
  });
});

describe('which lens the filters are standing in', () => {
  it('is always one of them, and All is the one that owns neither field', () => {
    expect(lensOf(NO_FILTERS)).toBe('all');
    expect(lensOf({ ...NO_FILTERS, status: 'configured' })).toBe('configured');
    expect(lensOf({ ...NO_FILTERS, status: 'draft' })).toBe('draft');
    expect(lensOf({ ...NO_FILTERS, status: 'approved' })).toBe('approved');
    expect(lensOf({ ...NO_FILTERS, tested: 'never' })).toBe('never');
  });

  it('is not moved by the finder, which owns none of a lens', () => {
    // A search and a component are a question about what a rule is about;
    // neither says anything about where it is in its life.
    expect(lensOf({ ...NO_FILTERS, search: 'person', reach: 'PersonName', owner: 'priya' })).toBe('all');
    expect(lensOf({ ...NO_FILTERS, status: 'draft', severity: 'error' })).toBe('draft');
  });
});

describe('the set the lenses count inside', () => {
  it('is the finder on its own, with the lifecycle lifted out', () => {
    expect(finderOnly({ ...NO_FILTERS, search: 'x', status: 'draft', tested: 'never' })).toEqual({
      ...NO_FILTERS,
      search: 'x',
      ...NO_LIFECYCLE,
    });
  });
});
