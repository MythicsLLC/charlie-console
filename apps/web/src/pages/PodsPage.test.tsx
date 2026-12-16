/* Which modules a pod runs, and narrowing the page by them.
 *
 * A pod is a Fusion instance and an instance runs several modules at once, so
 * unlike a report's single module this is a set. What matters here is that a
 * pod with nothing recorded is told apart from one that runs nothing, that
 * the filter asks "which pods run this" rather than "which pods are this",
 * and that the counts beside each module describe what choosing it gives.
 */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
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

function fakeApi(input: string | URL | Request): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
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

beforeEach(() => vi.stubGlobal('fetch', vi.fn(fakeApi)));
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

it('narrows to the pods that run one module, overlaps included', async () => {
  show();
  await listed();
  // Core HR is run by two of the four, and one of those runs Absence too:
  // choosing it asks which pods run it, not which pods are only it.
  await userEvent.selectOptions(screen.getByLabelText('Module'), '1');
  expect(await listed()).toEqual(['ACME-UAT', 'ACME-PROD']);
  await userEvent.selectOptions(screen.getByLabelText('Module'), '3');
  await screen.findByText('ACME-PAY');
  expect(Array.from(document.querySelectorAll('.pod-name')).map((e) => e.textContent)).toEqual(['ACME-PAY']);
});

it('counts each module by the pods choosing it would give', async () => {
  show();
  await listed();
  const options = within(screen.getByLabelText('Module')).getAllByRole('option');
  const labels = options.map((o) => o.textContent);
  expect(labels).toContain('Core HR (2)');
  expect(labels).toContain('Absence (1)');
  expect(labels).toContain('Payroll (1)');
  expect(labels).toContain('No modules recorded (1)');
});

it('can be asked for the pods nobody has recorded a module for', async () => {
  show();
  await listed();
  await userEvent.selectOptions(screen.getByLabelText('Module'), '0');
  await screen.findByText('ACME-OLD');
  expect(Array.from(document.querySelectorAll('.pod-name')).map((e) => e.textContent)).toEqual(['ACME-OLD']);
});

it('says how much of the page a narrowing is showing, and offers the way back', async () => {
  show();
  await listed();
  await userEvent.selectOptions(screen.getByLabelText('Module'), '1');
  expect(await screen.findByText('2 pods of 4')).toBeTruthy();
  await userEvent.selectOptions(screen.getByLabelText('Module'), '');
  expect(await listed()).toHaveLength(4);
});
