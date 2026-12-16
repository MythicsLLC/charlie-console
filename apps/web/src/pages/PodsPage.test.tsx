/* The pods page lists pods, and says nothing about modules.
 *
 * Which HDL Library modules a Fusion instance runs was recorded here once:
 * a checkbox group in the form, a chip on every row and a filter over the
 * list. None of it is here any more - it is not a thing set up at pod
 * level - so what these cover is that the list is the list, and that
 * nothing about modules has been left behind on it.
 */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { PodsPage } from './PodsPage';

const ME = { id: 1, username: 'admin', displayName: 'admin', role: 'admin', theme: null, csrfToken: 'c' };

const MODULES = [
  { id: 1, name: 'Core HR', businessObjects: [] },
  { id: 2, name: 'Absence', businessObjects: [] },
  { id: 3, name: 'Payroll', businessObjects: [] },
];

function pod(id: number, name: string, moduleIds: number[], moduleNames: string[]) {
  return {
    id,
    name,
    customer: 'ACME Corporation',
    env: 'UAT',
    baseUrl: 'https://acme.example.com',
    serviceAccount: 'charlie',
    secretSet: true,
    secretSetAt: null,
    secretSetBy: 'admin',
    status: 'Connected',
    checkedAt: null,
    checkDetail: '',
    checkedBy: '',
    workspaceCount: 0,
    canLoad: true,
    moduleIds,
    moduleNames,
  };
}

/* One pod on two modules, one on a module it shares, one on a module of its
   own, and one nobody has recorded. Laid out so no answer is right by
   accident: ACME-UAT and ACME-PROD overlap on Core HR but differ elsewhere. */
const PODS = [
  pod(1, 'ACME-UAT', [1, 2], ['Absence', 'Core HR']),
  pod(2, 'ACME-PROD', [1], ['Core HR']),
  pod(3, 'ACME-PAY', [3], ['Payroll']),
  pod(4, 'ACME-OLD', [], []),
];

/** What the page has written back, newest last: the bodies of its PATCHes. */
const saved: { moduleIds?: number[]; customer?: string }[] = [];

function fakeApi(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  if (init?.method === 'PATCH' && init.body) saved.push(JSON.parse(String(init.body)));
  // `/api/pods` is the list; the panel under each row asks for that pod's
  // own reference data and its last load, which are not pods and must not be
  // answered with the list.
  const body = url.includes('/api/catalog')
    ? MODULES
    : /\/api\/pods\/\d+\/reference\/loads\/latest/.test(url)
      ? null
      : /\/api\/pods\/\d+\//.test(url)
        ? []
        : /\/api\/pods(\?|$)/.test(url)
          ? PODS
          : url.includes('/api/auth/me')
            ? ME
            : [];
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
}

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['me'], ME);
  render(
    <MemoryRouter initialEntries={['/pods']}>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <PodsPage />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

/** The pod codes the list is showing, in order. */
async function listed(): Promise<string[]> {
  await screen.findByText('ACME-UAT');
  return Array.from(document.querySelectorAll('.pod-name')).map((el) => el.textContent ?? '');
}

beforeEach(() => {
  saved.length = 0;
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});
afterEach(() => vi.unstubAllGlobals());

it('shows every pod', async () => {
  show();
  expect(await listed()).toEqual(['ACME-UAT', 'ACME-PROD', 'ACME-PAY', 'ACME-OLD']);
});

it('does not list a pod\u2019s modules on its row', async () => {
  // The modules are what the page is narrowed by, not a fact each row
  // repeats: four rows of chips said the same four things the filter above
  // them already says, and pushed what a pod is actually for - its
  // reference data and whether it is reachable - further down the row.
  show();
  const row = (await screen.findByText('ACME-UAT')).closest('.row-item')!;
  expect(within(row as HTMLElement).queryByText('Core HR')).toBeNull();
  const none = (await screen.findByText('ACME-OLD')).closest('.row-item')!;
  expect(within(none as HTMLElement).queryByText('No modules recorded')).toBeNull();
});

it('has no module filter over the list, and no module on the form', async () => {
  show();
  await listed();
  expect(screen.queryByLabelText('Module')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: '+ Add pod' }));
  const form = await screen.findByRole('dialog', { name: 'Add pod' });
  expect(within(form).queryByText('Modules live on this pod')).toBeNull();
  for (const m of MODULES) expect(within(form).queryByLabelText(m.name)).toBeNull();
});

it('keeps the modules a pod already had rather than emptying them', async () => {
  /* The form no longer asks, which is not the same as the form answering
     "none": editing a pod's password must not quietly clear a field that
     is not on screen to be cleared. */
  show();
  await listed();
  await userEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]!);
  const form = await screen.findByRole('dialog', { name: 'Edit ACME-UAT' });
  const customer = within(form).getByLabelText('Customer');
  await userEvent.clear(customer);
  await userEvent.type(customer, 'Renamed');
  // It writes on leaving the field, which is what the footer promises.
  await userEvent.tab();
  await waitFor(() => expect(saved.at(-1)).toMatchObject({ customer: 'Renamed', moduleIds: [1, 2] }));
});
