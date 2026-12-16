/* Finding a rule to attach, when the library has hundreds of them.
 *
 * This dialog is the other end of the Rule Library: the same pool, the same
 * problem of finding one in it, and until now a flat column of checkboxes
 * with nothing to narrow it by. It carries the library's own finder, minus
 * the three pickers that walk the catalog - every rule offered here already
 * fits the component standing in the title, so narrowing by module would
 * offer one answer and take a line to do it.
 *
 * What these cover is that the line is there and really narrows, and the
 * thing a filter over a tick list has to get right: narrowing is not
 * unticking, so what is ticked out of sight is still going to be added.
 */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Me } from '../../api/auth';
import type { BusinessObject, Component, Module, Rule } from '../../api/core';
import type { ComponentState } from '../../api/journey';
import { Journey } from './Journey';
import { factsFor } from './model';
import { STEPS } from './status';

const MODULE: Module = { id: 1, name: 'Core HR', businessObjects: [] };
const BO: BusinessObject = { id: 5, name: 'Worker', components: [] };
const PERSON: Component = {
  id: 11,
  name: 'PersonName',
  mandatory: true,
  parentId: null,
  workspaceCount: 1,
  ruleCount: 0,
  attributeCount: 3,
  template: null,
};
const ADMIN: Me = { id: 1, username: 'admin', displayName: 'Admin', role: 'admin', theme: null, csrfToken: '' };

const rule = (id: number, over: Partial<Rule>): Rule => ({
  id,
  name: `Rule ${id}`,
  description: '',
  scope: 'component',
  kind: '',
  componentId: PERSON.id,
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
  testedAt: null,
  testedBy: '',
  testedWorkspaceId: null,
  testedWorkspaceName: '',
  usage: 0,
  updatedAt: '2026-11-02T09:00:00Z',
  ...over,
});

const LIBRARY: Rule[] = [
  rule(1, { name: 'Person number required', authorName: 'priya' }),
  rule(2, { name: 'Nationality is a known country', severity: 'warning', authorName: 'sam' }),
  rule(3, { name: 'Hire date is not in the future', scope: 'global', authorName: 'sam' }),
  rule(4, { name: 'Email is well formed', description: 'Reads ref_lookup for the domain', authorName: 'dev' }),
];

function fakeApi(input: RequestInfo | URL): Promise<Response> {
  const url = String(input);
  const body = url.includes('/rules/available')
    ? LIBRARY.map((r) => r.id)
    : url.includes('/api/rules')
      ? LIBRARY
      : url.includes('/rules')
        ? []
        : {};
  return Promise.resolve(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }));
}

beforeEach(() => vi.stubGlobal('fetch', vi.fn(fakeApi)));
afterEach(() => vi.unstubAllGlobals());

async function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <Journey
            module={MODULE}
            bo={BO}
            component={PERSON}
            facts={factsFor(PERSON, BO.id, undefined)}
            step={STEPS.findIndex((s) => s.id === 'rules') + 1}
            onStep={() => {}}
            onGoToUpload={() => {}}
            panelProps={{
              workspaceId: 1,
              state: undefined as ComponentState | undefined,
              workbookFile: null,
              workbookStatus: '',
              me: ADMIN,
              onUpload: () => {},
            }}
          />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await userEvent.click((await screen.findAllByRole('button', { name: '+ Add rules' }))[0]!);
  return screen.findByRole('dialog', { name: /Add rules to PersonName/ });
}

/** The names of the rules the dialog is currently offering. A row's title
 *  carries the tags for what the rule does to the load after the name, so
 *  only the first text node of it is the name. */
const offered = () =>
  Array.from(document.querySelectorAll('.picker-list .row-title')).map((el) => el.firstChild?.textContent?.trim());

it('narrows the rules on offer by a search', async () => {
  await open();
  expect(await screen.findByText('Person number required')).toBeInTheDocument();
  await userEvent.type(screen.getByRole('searchbox', { name: 'Search rules' }), 'nationality');
  expect(offered()).toEqual(['Nationality is a known country']);
});

it('searches the SQL and the description, not only the name', async () => {
  await open();
  await screen.findByText('Person number required');
  await userEvent.type(screen.getByRole('searchbox', { name: 'Search rules' }), 'ref_lookup');
  expect(offered()).toEqual(['Email is well formed']);
});

it('narrows by what a rule is written for, what it does and who wrote it', async () => {
  await open();
  await screen.findByText('Person number required');
  await userEvent.selectOptions(screen.getByLabelText('Validation type'), 'warning');
  expect(offered()).toEqual(['Nationality is a known country']);
  await userEvent.selectOptions(screen.getByLabelText('Validation type'), '');

  await userEvent.selectOptions(screen.getByLabelText('Written for'), 'global');
  expect(offered()).toEqual(['Hire date is not in the future']);
  await userEvent.selectOptions(screen.getByLabelText('Written for'), '');

  await userEvent.selectOptions(screen.getByLabelText('Written by'), 'sam');
  expect(offered()).toHaveLength(2);
});

it('does not offer the three pickers that would have one answer', async () => {
  // Every rule here fits PersonName already.
  await open();
  await screen.findByText('Person number required');
  expect(screen.queryByLabelText('Module')).toBeNull();
  expect(screen.queryByLabelText('Business object')).toBeNull();
  expect(screen.queryByLabelText('Component')).toBeNull();
});

it('keeps a rule ticked when the filters hide it, and says so', async () => {
  await open();
  await screen.findByText('Person number required');
  await userEvent.click(screen.getByRole('checkbox', { name: /Person number required/ }));
  expect(screen.getByRole('button', { name: 'Add 1 rule' })).toBeEnabled();

  await userEvent.type(screen.getByRole('searchbox', { name: 'Search rules' }), 'nationality');
  expect(offered()).toEqual(['Nationality is a known country']);
  // Still going to be added, and the line above the list says it is.
  expect(screen.getByRole('button', { name: 'Add 1 rule' })).toBeEnabled();
  expect(screen.getByText(/1 ticked out of sight/)).toBeInTheDocument();
});

it('says how much of the list is in front of you, and offers the way back', async () => {
  await open();
  await screen.findByText('Person number required');
  expect(screen.getByText('4 rules')).toBeInTheDocument();
  await userEvent.type(screen.getByRole('searchbox', { name: 'Search rules' }), 'nationality');
  expect(screen.getByText('1 of 4')).toBeInTheDocument();
  await userEvent.type(screen.getByRole('searchbox', { name: 'Search rules' }), 'zzz');
  await userEvent.click(screen.getByRole('button', { name: 'Clear search and filters' }));
  expect(offered()).toHaveLength(4);
});
