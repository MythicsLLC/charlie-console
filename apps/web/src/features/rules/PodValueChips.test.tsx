/* The pod's own codes, as chips in the SQL editor.
 *
 * What matters is that the codes offered are the ones that pod returned,
 * and that clicking one puts it in the query quoted - a rule comparing
 * against a value types it exactly once, here, rather than from memory.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PodValueChips } from './PodValueChips';

const POD = { id: 3, name: 'ACME-UAT', env: 'UAT' };

function fakeApi(input: string | URL | Request): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  let body: unknown = {};
  if (url.includes('/api/pods')) {
    body = [POD];
  } else if (url.includes('/api/rules/pod-values')) {
    const asked = new URL(url, 'http://x');
    body = {
      lookups: ['ACTION_TYPE', 'ASSIGNMENT_STATUS'],
      values: asked.searchParams.get('lookup')
        ? [
            { value: 'HIRE', meaning: 'Hire', enabled: true },
            { value: "O'BRIEN", meaning: 'A code with an apostrophe', enabled: true },
            { value: 'GLB_TRANSFER', meaning: 'Global transfer', enabled: false },
          ]
        : [],
    };
  }
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
}

/* The panel as the editor renders it: the button that opens it belongs to
 * the SQL box's toolbar, so the test owns `open` the way the page does. */
function show(open = true) {
  const onInsert = vi.fn();
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PodValueChips open={open} onClose={onClose} onInsert={onInsert} />
    </QueryClientProvider>,
  );
  return { onInsert, onClose };
}

beforeEach(() => vi.stubGlobal('fetch', vi.fn(fakeApi)));
afterEach(() => vi.unstubAllGlobals());

describe('the pod’s codes in the SQL editor', () => {
  it('asks nothing of the pod while it is shut', () => {
    show(false);
    expect(screen.queryByLabelText('Values from a pod')).not.toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes('pod-values'))).toBe(false);
  });

  it('offers the pod’s lookups, then the codes in one of them', async () => {
    show();
    // The panel opens with the editor, so the pod's lookups are still on
    // their way: it is the options that say they have arrived.
    await screen.findByRole('option', { name: 'ACTION_TYPE' });
    // Nothing is offered until a lookup is chosen: a pod holds thousands.
    expect(screen.queryByRole('button', { name: 'HIRE' })).not.toBeInTheDocument();

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Lookup' }), 'ACTION_TYPE');
    await waitFor(() => expect(screen.getByRole('button', { name: 'HIRE' })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'GLB_TRANSFER' })).toBeInTheDocument();
  });

  it('puts the code in the query, quoted, and escapes one that would break it', async () => {
    const { onInsert } = show();
    // The panel opens with the editor, so the pod's lookups are still on
    // their way: it is the options that say they have arrived.
    await screen.findByRole('option', { name: 'ACTION_TYPE' });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Lookup' }), 'ACTION_TYPE');

    await userEvent.click(await screen.findByRole('button', { name: 'HIRE' }));
    expect(onInsert).toHaveBeenCalledWith("'HIRE'");

    // An apostrophe in a code would close the string it is in.
    await userEvent.click(screen.getByRole('button', { name: "O'BRIEN" }));
    expect(onInsert).toHaveBeenLastCalledWith("'O''BRIEN'");
  });

  it('says so when the pod has no values loaded', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input);
        const body = url.includes('/api/pods') ? [POD] : { lookups: [], values: [] };
        return Promise.resolve(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }));
      }),
    );
    show();
    expect(await screen.findByText(/no lookup values loaded/i)).toBeInTheDocument();
  });
});
