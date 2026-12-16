/* The Report Library's three narrowings.
 *
 * The library is one flat list shared by every pod, and until now the only
 * thing that narrowed it was a report's category. A customer running Core HR
 * and Absence saw both sets together with nothing saying which was which.
 *
 * What matters here is that the three narrowings - module, category, what is
 * typed - hold at the same time without interfering, that the category counts
 * describe what the module has already left rather than the whole library
 * (otherwise a count promises rows that pressing it does not give), and that
 * the reports nobody has filed can be asked for on their own.
 */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ReportsPage } from './ReportsPage';

const ME = { id: 1, username: 'admin', displayName: 'admin', role: 'admin', theme: null, csrfToken: 'c' };

const MODULES = [
  { id: 1, name: 'Core HR', businessObjects: [] },
  { id: 2, name: 'Absence', businessObjects: [] },
];

function report(id: number, name: string, category: string, moduleId: number | null, moduleName: string) {
  return {
    id,
    name,
    catalogPath: `/Custom/Charlie/${name}.xdo`,
    category,
    moduleId,
    moduleName,
    attributeFormat: 'xlsx',
    tableName: `rpt_${id}`,
    columns: [],
    columnsAt: null,
    params: {},
    createdBy: 'admin',
    createdAt: new Date().toISOString(),
  };
}

/* Two modules, three categories, and one report nobody has filed. Laid out so
   that no single narrowing can give the right answer by accident. */
const REPORTS = [
  report(1, 'Legislations', 'lookup', 1, 'Core HR'),
  report(2, 'Person mandatory', 'mandatory', 1, 'Core HR'),
  report(3, 'Absence lookups', 'lookup', 2, 'Absence'),
  report(4, 'Absence rules', 'validation', 2, 'Absence'),
  report(5, 'Unfiled legacy', 'lookup', null, ''),
];

function fakeApi(input: string | URL | Request): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  const body = url.includes('/api/catalog')
    ? MODULES
    : url.includes('/api/reports')
      ? REPORTS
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
    <MemoryRouter initialEntries={['/reports']}>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <ReportsPage />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

/** The report names the table is showing, in order. */
async function listed(): Promise<string[]> {
  const table = await screen.findByRole('table');
  return within(table)
    .getAllByRole('row')
    .slice(1) // the header
    .map((r) => r.querySelector('.rl-name')?.textContent ?? '')
    .filter(Boolean);
}

beforeEach(() => vi.stubGlobal('fetch', vi.fn(fakeApi)));
afterEach(() => vi.unstubAllGlobals());

it('shows every report, and which module each belongs to', async () => {
  show();
  expect(await listed()).toHaveLength(5);
  const table = await screen.findByRole('table');
  const row = within(table)
    .getAllByRole('row')
    .find((r) => r.textContent?.includes('Legislations'));
  expect(row).toBeDefined();
  expect(within(row!).getByText('Core HR')).toBeInTheDocument();
});

it('narrows to one module', async () => {
  show();
  await screen.findByRole('table');
  await userEvent.selectOptions(screen.getByLabelText('Module'), '2');
  expect(await listed()).toEqual(['Absence lookups', 'Absence rules']);
});

it('narrows by module and category at once, each leaving the other alone', async () => {
  show();
  await screen.findByRole('table');
  await userEvent.selectOptions(screen.getByLabelText('Module'), '1');
  await userEvent.click(screen.getByRole('button', { name: /^Common Lookup/ }));
  // Core HR has two reports and one of them is a lookup: neither narrowing
  // alone gives this, so both are holding.
  expect(await listed()).toEqual(['Legislations']);
});

it('counts the categories within the module, not across the library', async () => {
  show();
  await screen.findByRole('table');
  const lookups = () => screen.getByRole('button', { name: /^Common Lookup/ });
  // Three lookups in all; one of them in Core HR.
  expect(lookups()).toHaveTextContent('3');
  await userEvent.selectOptions(screen.getByLabelText('Module'), '1');
  expect(lookups()).toHaveTextContent('1');
});

it('asks for the reports nobody has filed yet', async () => {
  show();
  await screen.findByRole('table');
  await userEvent.selectOptions(screen.getByLabelText('Module'), '0');
  expect(await listed()).toEqual(['Unfiled legacy']);
});

it('still narrows by what is typed, on top of the other two', async () => {
  show();
  await screen.findByRole('table');
  await userEvent.selectOptions(screen.getByLabelText('Module'), '2');
  await userEvent.type(screen.getByLabelText('Filter the reports'), 'rules');
  expect(await listed()).toEqual(['Absence rules']);
});

it('finds a report by the module it is in', async () => {
  show();
  await screen.findByRole('table');
  await userEvent.type(screen.getByLabelText('Filter the reports'), 'Core HR');
  expect(await listed()).toEqual(['Legislations', 'Person mandatory']);
});
