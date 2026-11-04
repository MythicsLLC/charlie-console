/* A pod's miscellaneous setup, per assignment type.
 *
 * What matters is that the types are the instance's own - read off the pod,
 * never typed - that each one's codes are saved under it, and that an
 * instance which reports none can still be set up by naming the lookup that
 * holds them.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MiscSetupDialog } from './MiscSetupDialog';
import type { Pod } from '../../api/core';

const POD = {
  id: 3,
  name: 'ACME-UAT',
  customer: 'ACME',
  env: 'UAT',
  baseUrl: 'https://acme.example',
  serviceAccount: 'SVC_HDL',
  status: 'Connected',
  miscSetup: null,
} as unknown as Pod;

const TYPES = {
  lookup: 'PER_ASG_TYPE',
  chosen: false,
  types: [
    { value: 'E', meaning: 'Employee', enabled: true },
    { value: 'C', meaning: 'Contingent worker', enabled: true },
  ],
  lookups: ['ACTION_TYPE', 'PER_ASG_TYPE'],
  actionCodes: [{ value: 'ADD_CWK', meaning: 'Add contingent worker', enabled: true }],
};

let types: unknown = TYPES;
const saved: unknown[] = [];

function fakeApi(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  let body: unknown = {};
  if (url.includes('/assignment-types')) {
    body = types;
  } else if (url.includes('/misc-setup')) {
    saved.push(JSON.parse(String(init?.body ?? '{}')));
    body = POD;
  }
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
}

function show() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MiscSetupDialog pod={POD} onClose={vi.fn()} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  types = TYPES;
  saved.length = 0;
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});
afterEach(() => vi.unstubAllGlobals());

describe('a pod’s miscellaneous setup', () => {
  it('asks the pod for its assignment types and gives each one its four events', async () => {
    show();
    // One box per event, per type: a contingent worker is added, not hired.
    expect(await screen.findByLabelText('Hire', { selector: '#misc_E_hire' })).toBeInTheDocument();
    // Named as the instance names them, and said to come from its own lookup.
    expect(screen.getByText('PER_ASG_TYPE')).toBeInTheDocument();
    expect(screen.getByText(/Employee$/)).toBeInTheDocument();
    expect(screen.getByLabelText('Hire', { selector: '#misc_C_hire' })).toBeInTheDocument();
    expect(screen.getByLabelText('Global transfer', { selector: '#misc_E_globalTransfer' })).toBeInTheDocument();
  });

  it('saves a code under the assignment type it was typed against', async () => {
    show();
    const box = await screen.findByLabelText('Hire', { selector: '#misc_C_hire' });
    await userEvent.type(box, 'ADD_CWK');
    await userEvent.tab();

    await waitFor(() => expect(saved.length).toBeGreaterThan(0));
    const last = saved[saved.length - 1] as {
      version: number;
      actionCodes: Record<string, Record<string, string[]>>;
    };
    expect(last.version).toBe(2);
    expect(last.actionCodes.C?.hire).toEqual(['ADD_CWK']);
    expect(last.actionCodes.E?.hire).toEqual([]);
  });

  it('lets an administrator name the lookup when the pod reports no types', async () => {
    types = { ...TYPES, lookup: '', types: [] };
    show();
    const picker = await screen.findByLabelText(/Which of its lookups holds them/);
    expect(screen.queryByLabelText('Hire', { selector: '#misc_E_hire' })).not.toBeInTheDocument();
    await userEvent.selectOptions(picker, 'PER_ASG_TYPE');
    await waitFor(() => expect(saved.length).toBeGreaterThan(0));
    expect((saved[saved.length - 1] as { assignmentTypeLookup: string }).assignmentTypeLookup).toBe('PER_ASG_TYPE');
  });
});
