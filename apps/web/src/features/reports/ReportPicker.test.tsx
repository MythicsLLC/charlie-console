/* The two dialogs behind a pod's reference data.
 *
 * `ReportPicker` is what a pod does with the reports it has: it offers only
 * those, and the only thing it does to one is run it again. `ReportChooser`
 * is where that set is decided, and is the one place the whole library is on
 * screen for a pod.
 *
 * What matters here is that the two stay separate - nothing in the loading
 * dialog edits or deletes a report, and nothing in the chooser loads one -
 * and that a pod with an empty set says so rather than showing a blank
 * table.
 */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Report } from '../../api/reports';
import { ReportChooser } from './ReportChooser';
import { ReportPicker } from './ReportPicker';

/** By name, so a fixture cannot say Absence and mean Core HR. */
const MODULE_IDS: Record<string, number> = { 'Core HR': 1, Absence: 2 };

function report(id: number, name: string, category: string, moduleName = 'Core HR'): Report {
  return {
    id,
    name,
    catalogPath: `/Custom/Charlie/${name}.xdo`,
    category,
    moduleId: MODULE_IDS[moduleName] ?? null,
    moduleName,
    attributeFormat: 'xlsx',
    tableName: `rpt_${id}`,
    columns: [],
    columnsAt: null,
    params: {},
    createdBy: 'admin',
    createdAt: new Date().toISOString(),
  } as unknown as Report;
}

const LIBRARY = [
  report(1, 'Legislations', 'lookup'),
  report(2, 'Grades', 'lookup'),
  report(3, 'Person mandatory', 'mandatory'),
  report(4, 'Absence lookups', 'lookup', 'Absence'),
];
/** What one pod was given: two of the library's four. */
const ON_POD = [LIBRARY[0]!, LIBRARY[2]!];

/** The HDL Library's modules, as the filter's select offers them. */
const MODULES = [
  { id: 1, name: 'Core HR', businessObjects: [] },
  { id: 2, name: 'Absence', businessObjects: [] },
];

function wrap(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Seeded rather than fetched: these dialogs are rendered on their own
  // here, so nothing else would answer for the catalog.
  client.setQueryData(['catalog'], MODULES);
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ToastProvider>{node}</ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

const noop = () => Promise.resolve({}) as Promise<never>;

function picker(over: Partial<React.ComponentProps<typeof ReportPicker>> = {}) {
  wrap(
    <ReportPicker
      podName="ACME-UAT"
      reports={ON_POD}
      loaded={[]}
      admin
      busy={false}
      onLoad={noop}
      onClear={noop}
      onRemove={noop}
      onAddReports={() => {}}
      onClose={() => {}}
      {...over}
    />,
  );
}

class NoResize {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => vi.stubGlobal('ResizeObserver', NoResize));
afterEach(() => vi.unstubAllGlobals());

it('offers the reports the pod has, and not the rest of the library', async () => {
  picker();
  expect(await screen.findByText('Legislations')).toBeTruthy();
  expect(screen.getByText('Person mandatory')).toBeTruthy();
  // On the library, never given to this pod.
  expect(screen.queryByText('Grades')).toBeNull();
  expect(screen.queryByText('Absence lookups')).toBeNull();
});

it('does not edit a report, and its Delete is about the pod and not the library', async () => {
  picker();
  await screen.findByText('Legislations');
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Sync' })).toHaveLength(ON_POD.length);
  // A report belongs to the library and is changed there. What this row
  // takes away is this pod's copy of it, and the button says so.
  for (const del of screen.getAllByRole('button', { name: 'Delete' }))
    expect(del).toHaveAttribute('title', expect.stringContaining('off ACME-UAT'));
});

it('offers the way out and nothing else until something is ticked', async () => {
  // There is no batch to start with nothing chosen: the button that ran
  // every lookup and mandatory-fields report has gone, because one button
  // that syncs a different set depending on the ticks has to be read
  // before it can be pressed.
  picker();
  await screen.findByText('Legislations');
  const foot = within(document.querySelector('.rp-foot') as HTMLElement);
  expect(foot.getAllByRole('button').map((b) => b.textContent)).toEqual(['Close']);
});

it('says sync, not load, on the button that starts a batch', async () => {
  picker();
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Sync Legislations' }));
  expect(screen.getByRole('button', { name: /^Sync 1 report$/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Load/ })).toBeNull();
});

it('offers the library from the top, and says so when the pod has nothing', async () => {
  const onAddReports = vi.fn();
  picker({ reports: [], onAddReports });
  expect(await screen.findByText(/No reports on this pod yet/)).toBeTruthy();
  await userEvent.click(screen.getAllByRole('button', { name: '+ Add reports' })[0]!);
  expect(onAddReports).toHaveBeenCalled();
});

it('tells somebody who cannot change the set who can', async () => {
  picker({ reports: [], onAddReports: undefined });
  expect(await screen.findByText(/Ask an administrator/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '+ Add reports' })).toBeNull();
});

it('the chooser shows the whole library, ticked where the pod already has it', async () => {
  wrap(
    <ReportChooser
      podName="ACME-UAT"
      reports={LIBRARY}
      chosen={ON_POD.map((r) => r.id)}
      saving={false}
      onSave={noop}
      onClose={() => {}}
    />,
  );
  for (const r of LIBRARY) expect(await screen.findByText(r.name)).toBeTruthy();
  const box = (name: string) => screen.getByRole('checkbox', { name: `Add ${name} to ACME-UAT` }) as HTMLInputElement;
  expect(box('Legislations').checked).toBe(true);
  expect(box('Person mandatory').checked).toBe(true);
  expect(box('Grades').checked).toBe(false);
});

it('the chooser saves the whole set, and says what it changed', async () => {
  const onSave = vi.fn(() => Promise.resolve({}));
  wrap(
    <ReportChooser
      podName="ACME-UAT"
      reports={LIBRARY}
      chosen={[1]}
      saving={false}
      onSave={onSave as never}
      onClose={() => {}}
    />,
  );
  await screen.findByText('Grades');
  // Nothing changed yet, so there is nothing to save.
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  await userEvent.click(screen.getByRole('checkbox', { name: 'Add Grades to ACME-UAT' }));
  await userEvent.click(screen.getByRole('checkbox', { name: 'Add Legislations to ACME-UAT' }));
  expect(await screen.findByText(/1 report added · 1 report removed/)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(onSave).toHaveBeenCalledWith([2]);
});

it('the chooser does not load anything: that is the other dialog', async () => {
  wrap(
    <ReportChooser podName="ACME-UAT" reports={LIBRARY} chosen={[]} saving={false} onSave={noop} onClose={() => {}} />,
  );
  await screen.findByText('Grades');
  expect(screen.queryByRole('button', { name: /Sync/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /Load/ })).toBeNull();
});

it('the chooser narrows by what is typed, without unticking what it hides', async () => {
  wrap(
    <ReportChooser podName="ACME-UAT" reports={LIBRARY} chosen={[1]} saving={false} onSave={noop} onClose={() => {}} />,
  );
  await screen.findByText('Grades');
  await userEvent.type(screen.getByLabelText('Filter the reports'), 'Absence');
  const table = await screen.findByRole('table');
  expect(within(table).queryByText('Legislations')).toBeNull();
  await userEvent.click(screen.getByRole('checkbox', { name: 'Add Absence lookups to ACME-UAT' }));
  // Legislations is hidden, not unticked: one added, nothing removed.
  expect(await screen.findByText(/^1 report added$/)).toBeTruthy();
});

/* The three narrowings, in both dialogs. The module is the one the dialogs
   never had: it was a column you could read but not narrow by, which is the
   first thing a customer running several modules reaches for. */

it('narrows the chooser by module, and counts what each would give', async () => {
  wrap(
    <ReportChooser podName="ACME-UAT" reports={LIBRARY} chosen={[]} saving={false} onSave={noop} onClose={() => {}} />,
  );
  await screen.findByText('Grades');
  const options = within(screen.getByLabelText('Module'))
    .getAllByRole('option')
    .map((o) => o.textContent);
  expect(options).toContain('Core HR (3)');
  expect(options).toContain('Absence (1)');
  await userEvent.selectOptions(screen.getByLabelText('Module'), '2');
  const table = await screen.findByRole('table');
  expect(within(table).getByText('Absence lookups')).toBeTruthy();
  expect(within(table).queryByText('Legislations')).toBeNull();
});

it('narrows the picker by module too, on top of the type', async () => {
  picker({ reports: LIBRARY });
  await screen.findByText('Legislations');
  await userEvent.selectOptions(screen.getByLabelText('Module'), '1');
  // Core HR holds three: two lookups and the mandatory-fields one.
  expect(within(await screen.findByRole('table')).queryByText('Absence lookups')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: /^Mandatory Fields/ }));
  const table = await screen.findByRole('table');
  expect(within(table).getByText('Person mandatory')).toBeTruthy();
  expect(within(table).queryByText('Legislations')).toBeNull();
});

it('counts the types within the module, not across the whole list', async () => {
  picker({ reports: LIBRARY });
  await screen.findByText('Legislations');
  const lookups = () => screen.getByRole('button', { name: /^Common Lookup/ }).textContent;
  // Three lookups across the library; two of them in Core HR.
  expect(lookups()).toContain('3');
  await userEvent.selectOptions(screen.getByLabelText('Module'), '1');
  expect(lookups()).toContain('2');
});

it('offers the reports filed under no module as a question of its own', async () => {
  const unfiled = report(9, 'Loose ends', 'lookup', '');
  picker({ reports: [...LIBRARY, unfiled] });
  await screen.findByText('Loose ends');
  await userEvent.selectOptions(screen.getByLabelText('Module'), '0');
  const table = await screen.findByRole('table');
  expect(within(table).getByText('Loose ends')).toBeTruthy();
  expect(within(table).queryByText('Legislations')).toBeNull();
});

it('says which narrowing to widen when nothing matches', async () => {
  picker({ reports: LIBRARY });
  await screen.findByText('Legislations');
  await userEvent.type(screen.getByLabelText('Filter the reports'), 'nothing matches this');
  expect(await screen.findByText(/Widen the module, the type or what is typed/)).toBeTruthy();
});

/* Delete, which is the undo for having added the wrong report. It takes the
 * report off this pod and the rows this pod loaded from it, and leaves the
 * report in the library for Add reports to put back. */
describe('taking a report off the pod', () => {
  const held = [{ table: 'rpt_1', rows: 4200, loadedAt: new Date().toISOString() }] as never;

  it('offers Delete on every row, next to Sync', async () => {
    picker();
    await screen.findByText('Legislations');
    const rows = screen.getAllByRole('row').slice(1);
    for (const row of rows) expect(within(row).getByRole('button', { name: 'Delete' })).toBeTruthy();
  });

  it('asks before it goes, and says the report is not leaving the library', async () => {
    picker({ loaded: held });
    await screen.findByText('Legislations');
    const row = screen.getAllByRole('row').find((r) => within(r).queryByText('Legislations'))!;
    await userEvent.click(within(row).getByRole('button', { name: 'Delete' }));

    // The confirm, not the row behind it: the row's "This pod" cell says
    // the same number, which is the point of saying it here.
    await screen.findByRole('button', { name: 'Delete it' });
    const ask = within(screen.getAllByRole('dialog').at(-1)!);
    expect(ask.getByText(/4,200 rows/)).toBeTruthy();
    expect(ask.getByText(/stays in the Report Library/)).toBeTruthy();
    expect(ask.getByText(/back from Add reports/)).toBeTruthy();
  });

  it('throws the rows away first, then takes it off the pod', async () => {
    const order: string[] = [];
    const onClear = vi.fn(() => {
      order.push('clear');
      return Promise.resolve({});
    });
    const onRemove = vi.fn(() => {
      order.push('remove');
      return Promise.resolve({});
    });
    picker({ loaded: held, onClear, onRemove });
    await screen.findByText('Legislations');
    const row = screen.getAllByRole('row').find((r) => within(r).queryByText('Legislations'))!;
    await userEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete it' }));

    // The pod's list is what this dialog shows: a report taken off it
    // before its rows went would leave rows nothing here could reach.
    await vi.waitFor(() => expect(onRemove).toHaveBeenCalledWith([1]));
    expect(onClear).toHaveBeenCalledWith(1);
    expect(order).toEqual(['clear', 'remove']);
  });

  it('leaves the rows alone for a report that has loaded none', async () => {
    const onClear = vi.fn(noop);
    const onRemove = vi.fn(noop);
    picker({ loaded: [], onClear, onRemove });
    await screen.findByText('Legislations');
    const row = screen.getAllByRole('row').find((r) => within(r).queryByText('Legislations'))!;
    await userEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(/no data to lose/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Delete it' }));

    await vi.waitFor(() => expect(onRemove).toHaveBeenCalledWith([1]));
    expect(onClear).not.toHaveBeenCalled();
  });

  it('takes the ticked ones together, by the same name as the row does', async () => {
    const onRemove = vi.fn(noop);
    picker({ onRemove });
    await screen.findByText('Legislations');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Sync Legislations' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Sync Person mandatory' }));

    await userEvent.click(screen.getByRole('button', { name: 'Delete 2 reports' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete them' }));

    await vi.waitFor(() => expect(onRemove).toHaveBeenCalledWith([1, 3]));
  });

  it('offers no Delete to somebody who may not decide what the pod is for', async () => {
    picker({ onRemove: undefined, onAddReports: undefined });
    await screen.findByText('Legislations');
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });
});
