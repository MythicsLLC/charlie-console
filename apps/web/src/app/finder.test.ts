/* What the console's search finds, and in what order.
 *
 * One box for the whole console, so the two things worth pinning down are
 * what it will look through for a given account - never a list whose page
 * that account may not open - and what comes back first, which is the only
 * answer most people read.
 */

import { describe, expect, it } from 'vitest';

import type { Pod, Rule, UserRow, Workspace } from '../api/core';
import type { Report } from '../api/reports';
import { allItems, pageItems, search, sourcesFor, SHOWN, stepped, type Found } from './finder';

const WORKSPACES: Workspace[] = [
  {
    id: 1,
    name: 'ACME UAT Migration',
    podId: 2,
    componentIds: [],
    memberIds: [],
    ruleCount: 0,
    rulesByComponent: {},
    dateFormat: '',
    createdAt: '2026-09-01T00:00:00Z',
  } as unknown as Workspace,
];

const PODS: Pod[] = [
  { id: 2, name: 'ACME-UAT', customer: 'ACME Corporation', env: 'UAT' } as unknown as Pod,
  { id: 3, name: 'ACME-PROD', customer: 'ACME Corporation', env: 'PROD' } as unknown as Pod,
];

const RULES: Rule[] = [
  { id: 1, name: 'Person number required', description: 'Person number must always be present' } as unknown as Rule,
];

const REPORTS: Report[] = [{ id: 1, name: 'Lookup Codes Extract', tableName: 'ref_lookup' } as unknown as Report];

const USERS: UserRow[] = [
  { id: 7, username: 'priya', displayName: 'Priya Rao', role: 'analyst' } as unknown as UserRow,
];

const RECORDS = { workspaces: WORKSPACES, rules: RULES, pods: PODS, reports: REPORTS, users: USERS };

const labels = (found: Found[]) => found.map((f) => f.label);

describe('what each account may search', () => {
  it('offers an administrator every list, and only the pages they open', () => {
    expect(sourcesFor('admin')).toEqual({ workspaces: true, rules: true, pods: true, reports: true, users: true });
    expect(labels(pageItems('admin'))).toContain('Rule library');
    expect(labels(pageItems('admin'))).toContain('Users');
  });

  it('leaves the user list out for an analyst, who cannot open that page', () => {
    // The API would refuse it anyway; asking is a 403 per keystroke behind
    // the box that is meant to be the quick way round.
    expect(sourcesFor('analyst').users).toBe(false);
    expect(sourcesFor('analyst').rules).toBe(true);
    expect(labels(pageItems('analyst'))).not.toContain('Users');
  });

  it('leaves a customer with their own page and nothing else', () => {
    expect(sourcesFor('customer')).toEqual({
      workspaces: false,
      rules: false,
      pods: false,
      reports: false,
      users: false,
    });
    expect(labels(pageItems('customer'))).toEqual(['Dashboard']);
  });

  it('names a page by the name that role is shown it under', () => {
    // The same page, two names: the sidebar and the search have to agree.
    expect(labels(pageItems('admin'))).toContain('Workspaces');
    expect(labels(pageItems('analyst'))).toContain('My workspaces');
  });
});

describe('finding something', () => {
  const items = allItems('admin', RECORDS);
  const first = (wanted: string) => search(items, wanted).found[0];

  it('finds nothing at all until something is typed', () => {
    expect(search(items, '')).toEqual({ found: [], more: 0 });
    expect(search(items, '   ')).toEqual({ found: [], more: 0 });
  });

  it('puts the name that starts with what was typed first', () => {
    // "pods" is in the Pod rows' kind as well, and the page is what one
    // word most likely means.
    expect(first('pods')?.label).toBe('Pods');
    expect(first('acme-uat')?.label).toBe('ACME-UAT');
  });

  it('takes the words in any order, and looks at where a thing is too', () => {
    // The workspace, by the pod it is on: its own name says nothing of UAT.
    const found = search(items, 'migration acme').found;
    expect(found[0]?.label).toBe('ACME UAT Migration');
    expect(search(items, 'uat acme').found.map((f) => f.label)).toContain('ACME-UAT');
  });

  it('wants every word to fit something, so one wrong word finds nothing', () => {
    expect(search(items, 'acme nonsense').found).toEqual([]);
  });

  it('finds a rule by what it checks, and a report by the table it fills', () => {
    expect(first('always present')?.label).toBe('Person number required');
    expect(first('ref_lookup')?.label).toBe('Lookup Codes Extract');
  });

  it('finds a person by their username as well as their name', () => {
    expect(first('priya')?.kind).toBe('User');
    expect(first('Priya Rao')?.label).toBe('Priya Rao');
  });

  it('sends a record with no route of its own to the page that lists it', () => {
    expect(first('ACME-PROD')).toMatchObject({ to: '/pods', find: 'ACME-PROD' });
    // A workspace has one, so it opens on itself and asks for nothing to be
    // looked for when it gets there.
    expect(first('ACME UAT Migration')?.to).toBe('/workspaces/1');
    expect(first('ACME UAT Migration')?.find).toBeUndefined();
  });

  it('stops at a boxful and says how many more there were', () => {
    const many = Array.from({ length: SHOWN + 5 }, (_, i) => ({ id: `p-${i}`, name: `Pod ${i}` }) as unknown as Pod);
    const results = search(allItems('admin', { pods: many }), 'pod');
    expect(results.found).toHaveLength(SHOWN);
    // The 25 pods and the Pods page itself, which is what "pod" also says.
    expect(results.more).toBe(6);
  });
});

describe('walking the answers', () => {
  const found = [{ id: 'a' }, { id: 'b' }, { id: 'c' }] as unknown as Found[];

  it('wraps at both ends: a list this short is quicker from the bottom', () => {
    expect(stepped(found, 0, 1)).toBe(1);
    expect(stepped(found, 2, 1)).toBe(0);
    expect(stepped(found, 0, -1)).toBe(2);
  });

  it('stays at the top when there is nothing to walk', () => {
    expect(stepped([], 0, 1)).toBe(0);
  });
});
