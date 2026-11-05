/* The codes a rule will meet, as chips in the SQL editor.
 *
 * What matters is that the codes offered are the ones that pod's setup names
 * for the kind of assignment they belong to - an employee's hire is not a
 * contingent worker's - and that clicking one puts it in the query quoted. A
 * rule comparing against a value types it exactly once, here, rather than
 * from memory.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PodCodeChips } from './PodCodeChips';

const CODES = {
  podId: 3,
  podName: 'ACME-UAT',
  note: '',
  assignmentTypes: [
    { value: 'E', groups: { hire: ['HIRE'], rehire: ['REHIRE'], termination: ['TERM'] } },
    { value: 'C', groups: { hire: ['ADD_CWK'] } },
  ],
};

let answer: unknown = CODES;

const WORKSPACES = [
  { id: 7, name: 'ACME UAT Migration' },
  { id: 9, name: 'ACME Prod Cutover' },
];

function fakeApi(input: string | URL | Request): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  const body = url.includes('/api/rules/pod-codes') ? answer : url.includes('/api/workspaces') ? WORKSPACES : {};
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
}

/* The panel as the editor renders it: the button that opens it belongs to the
 * SQL box's toolbar, so the test owns `open` the way the page does. */
function show(workspaceId: number | null, open = true) {
  const onInsert = vi.fn();
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PodCodeChips workspaceId={workspaceId} open={open} onClose={onClose} onInsert={onInsert} />
    </QueryClientProvider>,
  );
  return { onInsert, onClose };
}

const asked = () => vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes('pod-codes'));

beforeEach(() => {
  answer = CODES;
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});
afterEach(() => vi.unstubAllGlobals());

describe('the pod’s codes in the SQL editor', () => {
  it('asks nothing of the pod while it is shut', () => {
    show(7, false);
    expect(screen.queryByText(/Codes from/)).not.toBeInTheDocument();
    expect(asked()).toBe(false);
  });

  it('offers each assignment type’s own codes, and inserts one quoted', async () => {
    const { onInsert } = show(7);

    expect(await screen.findByText('ACME-UAT')).toBeInTheDocument();
    // The type itself is a value a rule compares against, so it is a chip too.
    expect(screen.getByRole('button', { name: 'E' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'C' })).toBeInTheDocument();
    // An employee is hired by one code and a contingent worker added by
    // another; both are offered under their own type.
    expect(screen.getByRole('button', { name: 'HIRE' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ADD_CWK' })).toBeInTheDocument();
    // An event the setup says nothing about offers nothing at all.
    expect(screen.getAllByText('Hire')).toHaveLength(2);
    expect(screen.queryByText('Global transfer')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'HIRE' }));
    expect(onInsert).toHaveBeenCalledWith("'HIRE'");
  });

  it('opens on a workspace of its own when Test SQL has not chosen one', async () => {
    // A rule is often written before anybody has run it, and a panel that
    // asks for a workspace first is a panel nobody opens twice.
    const { onInsert } = show(null);
    await userEvent.click(await screen.findByRole('button', { name: 'HIRE' }));
    expect(onInsert).toHaveBeenCalledWith("'HIRE'");
    expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes('workspaceId=7'))).toBe(true);
  });

  it('reads another workspace’s pod without shutting', async () => {
    show(7);
    await screen.findByRole('button', { name: 'HIRE' });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Codes from which workspace' }), '9');
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes('workspaceId=9'))).toBe(true),
    );
    // What was on the screen stays there while the next answer is read.
    expect(screen.getByRole('button', { name: 'HIRE' })).toBeInTheDocument();
  });

  it('shuts on Hide, and leaves the query alone', async () => {
    const { onClose, onInsert } = show(7);
    await userEvent.click(await screen.findByRole('button', { name: 'Hide' }));
    expect(onClose).toHaveBeenCalled();
    expect(onInsert).not.toHaveBeenCalled();
  });

  it('passes on what an administrator would have to fix', async () => {
    answer = { ...CODES, assignmentTypes: [], note: 'ACME-UAT has not reported its assignment types yet.' };
    show(7);
    await waitFor(() => expect(screen.getByText(/has not reported its assignment types/)).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'HIRE' })).not.toBeInTheDocument();
  });
});
