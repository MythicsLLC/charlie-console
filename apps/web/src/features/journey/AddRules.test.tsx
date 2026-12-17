/* Attaching library rules to a workspace, when the library has hundreds of
 * them and the workspace has dozens of components.
 *
 * This dialog is the other end of the Rule Library: the same pool, the same
 * problem of finding one in it, and a second problem the library does not
 * have. A consultant setting a workspace up is not looking for *a* rule -
 * they are working down a structure asking "what has the library already got
 * for this one" about each component in turn, and the dialog used to answer
 * that for exactly the component whose step it was opened from. The next
 * component meant closing it, finding that component in the tree, opening
 * its journey, walking to step 6 and pressing the button again.
 *
 * So what these cover is the two things it now has to get right:
 *
 *   - the three pickers move the dialog rather than narrow it. They walk
 *     the workspace's own structure - a rule cannot be attached to a
 *     component this workspace does not carry - and picking a component
 *     retargets the pool, the count and the button.
 *   - the line under them does narrow, and a generic rule is findable
 *     through it: a check written for every component of Worker, or for
 *     every component there is, is offered beside the ones written for this
 *     component alone, and in a flat list of names the two were
 *     indistinguishable.
 *
 * Plus the thing any filter over a tick list has to get right: narrowing is
 * not unticking, so what is ticked out of sight is still going to be added.
 */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Me } from '../../api/auth';
import type { BusinessObject, Component, Module, Rule, Workspace } from '../../api/core';
import type { ComponentState } from '../../api/journey';
import { Journey } from './Journey';
import { factsFor } from './model';
import { STEPS } from './status';

const component = (id: number, name: string): Component => ({
  id,
  name,
  mandatory: true,
  parentId: null,
  workspaceCount: 1,
  ruleCount: 0,
  attributeCount: 3,
  template: null,
});

const PERSON = component(11, 'PersonName');
const EMAIL = component(12, 'PersonEmail');
const ADDRESS = component(21, 'Address');

const BO: BusinessObject = { id: 5, name: 'Worker', components: [PERSON, EMAIL] };
const OTHER_BO: BusinessObject = { id: 6, name: 'Location', components: [ADDRESS] };
const MODULE: Module = { id: 1, name: 'Core HR', businessObjects: [BO, OTHER_BO] };
/* A second module the workspace carries, so the module picker has something
   to pick and the business objects under it really change. */
const PAYROLL_BO: BusinessObject = { id: 7, name: 'Element Entry', components: [component(31, 'ElementEntry')] };
const PAYROLL: Module = { id: 2, name: 'Payroll', businessObjects: [PAYROLL_BO] };

const CATALOG: Module[] = [MODULE, PAYROLL];
const WORKSPACE: Workspace = {
  id: 1,
  name: 'ACME UAT',
  podId: 1,
  componentIds: [PERSON.id, EMAIL.id, ADDRESS.id, 31],
  memberIds: [],
  ruleCount: 0,
  rulesByComponent: {},
  dateFormat: '',
  createdAt: '2026-11-01T09:00:00Z',
  storage: null,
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
  // The generic ones: written for everything above this component rather
  // than for it, and offered here all the same.
  rule(3, { name: 'Hire date is not in the future', scope: 'global', componentId: null, authorName: 'sam' }),
  rule(4, {
    name: 'Email is well formed',
    description: 'Reads ref_lookup for the domain',
    scope: 'business_object',
    componentId: null,
    businessObjectId: BO.id,
    authorName: 'dev',
  }),
];

/** Which rules each component has going for it. PersonName is offered the
 *  lot; PersonEmail only the generic ones, which is what makes retargeting
 *  visible rather than a change of label. */
const AVAILABLE: Record<number, number[]> = {
  [PERSON.id]: [1, 2, 3, 4],
  [EMAIL.id]: [3, 4],
  [ADDRESS.id]: [3],
  31: [],
};

function fakeApi(input: RequestInfo | URL): Promise<Response> {
  const url = String(input);
  const available = /\/components\/(\d+)\/rules\/available/.exec(url);
  const body = available
    ? (AVAILABLE[Number(available[1])] ?? [])
    : url.endsWith('/api/workspaces')
      ? [WORKSPACE]
      : url.endsWith('/api/catalog')
        ? CATALOG
        : url.endsWith('/api/rules')
          ? LIBRARY
          : [];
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
  return screen.findByRole('dialog', { name: 'Add rules' });
}

/** The names of the rules the dialog is currently offering. A row's title
 *  carries the tags for what a rule is written for and what it does to the
 *  load after the name, so only the first text node of it is the name. */
const offered = () =>
  Array.from(document.querySelectorAll('.picker-list .row-title')).map((el) => el.firstChild?.textContent?.trim());

it('opens standing on the component whose step it was opened from', async () => {
  await open();
  expect(await screen.findByText('Person number required')).toBeInTheDocument();
  expect(screen.getByLabelText('Module')).toHaveValue('Core HR');
  expect(screen.getByLabelText('Business object')).toHaveValue('Worker');
  expect(screen.getByLabelText('Component')).toHaveValue(String(PERSON.id));
});

it('moves to another component in the workspace without being closed', async () => {
  // The five actions this replaces: close, find the component in the tree,
  // open its journey, walk to step 6, press the button again.
  await open();
  await screen.findByText('Person number required');
  await userEvent.selectOptions(screen.getByLabelText('Component'), String(EMAIL.id));
  expect(await screen.findByText('Hire date is not in the future')).toBeInTheDocument();
  expect(offered()).not.toContain('Person number required');
  expect(screen.getByRole('button', { name: 'Add rules' })).toBeDisabled();
});

it('offers only what the workspace carries, and follows the module down to a component', async () => {
  await open();
  await screen.findByText('Person number required');
  const objects = screen.getByLabelText('Business object');
  expect(within(objects).getByRole('option', { name: 'Worker' })).toBeInTheDocument();
  expect(within(objects).queryByRole('option', { name: 'Element Entry' })).toBeNull();

  // Choosing a module has to mean some component of it: the rules below are
  // a question about one component, and there is no half an answer.
  await userEvent.selectOptions(screen.getByLabelText('Module'), 'Payroll');
  expect(screen.getByLabelText('Business object')).toHaveValue('Element Entry');
  expect(screen.getByLabelText('Component')).toHaveValue('31');
});

it('drops the ticks when it moves, because they were about the other component', async () => {
  await open();
  await screen.findByText('Person number required');
  await userEvent.click(screen.getByRole('checkbox', { name: /Person number required/ }));
  expect(screen.getByRole('button', { name: 'Add 1 rule to PersonName' })).toBeEnabled();

  await userEvent.selectOptions(screen.getByLabelText('Component'), String(EMAIL.id));
  await screen.findByText('Hire date is not in the future');
  expect(screen.getByRole('button', { name: 'Add rules' })).toBeDisabled();
});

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

it('finds the generic rules, and says which they are', async () => {
  // The checks that are nobody's component in particular: the ones somebody
  // will meet again on the next component, and did not have to write.
  await open();
  await screen.findByText('Person number required');
  await userEvent.selectOptions(screen.getByLabelText('Level'), 'global');
  expect(offered()).toEqual(['Hire date is not in the future']);

  await userEvent.selectOptions(screen.getByLabelText('Level'), 'business_object');
  expect(offered()).toEqual(['Email is well formed']);

  await userEvent.selectOptions(screen.getByLabelText('Level'), 'component');
  expect(offered()).toEqual(['Person number required', 'Nationality is a known country']);
});

it('marks a generic rule in the list, where a name says nothing about it', async () => {
  await open();
  const row = (await screen.findByText('Hire date is not in the future')).closest('.row-title');
  expect(row?.textContent).toContain('generic');
});

it('narrows by what a rule does and who wrote it', async () => {
  await open();
  await screen.findByText('Person number required');
  await userEvent.selectOptions(screen.getByLabelText('Validation type'), 'warning');
  expect(offered()).toEqual(['Nationality is a known country']);
  await userEvent.selectOptions(screen.getByLabelText('Validation type'), '');

  await userEvent.selectOptions(screen.getByLabelText('Written by'), 'sam');
  expect(offered()).toHaveLength(2);
});

it('keeps a rule ticked when the filters hide it, and says so', async () => {
  await open();
  await screen.findByText('Person number required');
  await userEvent.click(screen.getByRole('checkbox', { name: /Person number required/ }));
  expect(screen.getByRole('button', { name: 'Add 1 rule to PersonName' })).toBeEnabled();

  await userEvent.type(screen.getByRole('searchbox', { name: 'Search rules' }), 'nationality');
  expect(offered()).toEqual(['Nationality is a known country']);
  // Still going to be added, and the line above the list says it is.
  expect(screen.getByRole('button', { name: 'Add 1 rule to PersonName' })).toBeEnabled();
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
