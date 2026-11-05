/* The pod's own codes, as chips in the SQL editor.
 *
 * What matters is that the codes offered are the ones that pod returned,
 * and that clicking one puts it in the query quoted - a rule comparing
 * against a value types it exactly once, here, rather than from memory.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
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
      // Asked for none in particular, the pod answers with its first.
      lookup: asked.searchParams.get('lookup') || 'ACTION_TYPE',
      values: [
        { value: 'HIRE', meaning: 'Hire', enabled: true },
        { value: "O'BRIEN", meaning: 'A code with an apostrophe', enabled: true },
        { value: 'GLB_TRANSFER', meaning: 'Global transfer', enabled: false },
      ],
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

  it('opens on the first lookup the pod holds, with its codes', async () => {
    // Naming a lookup first is a question nobody opening this can answer:
    // the instance's own names are what they came here to read.
    show();
    expect(await screen.findByRole('button', { name: 'HIRE' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'GLB_TRANSFER' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Lookup' })).toHaveValue('ACTION_TYPE');
    // And the others are a dropdown away.
    expect(screen.getByRole('option', { name: 'ASSIGNMENT_STATUS' })).toBeInTheDocument();
  });

  it('puts the code in the query, quoted, and escapes one that would break it', async () => {
    const { onInsert } = show();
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
