/* A pod's miscellaneous setup: a row per assignment type.
 *
 * What matters is that a type is typed in and its four events are saved under
 * it, that rows are added and taken away, and that what the pod reports is
 * offered as a suggestion without being the only thing that can be entered.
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

interface Setup {
  version: number;
  actionCodes: Record<string, Record<string, string[]>>;
}

let types: unknown = TYPES;
const saved: Setup[] = [];
const last = () => saved[saved.length - 1]!;

function fakeApi(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  let body: unknown = {};
  if (url.includes('/assignment-types')) {
    body = types;
  } else if (url.includes('/misc-setup')) {
    saved.push(JSON.parse(String(init?.body ?? '{}')) as Setup);
    body = POD;
  }
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
}

function show(pod: Pod = POD) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MiscSetupDialog pod={pod} onClose={vi.fn()} />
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
  it('saves a typed assignment type with its own codes', async () => {
    show();
    await userEvent.type(screen.getByLabelText('Assignment type 1'), 'C');
    await userEvent.type(screen.getByLabelText('Assignment type 1 — Hire'), 'ADD_CWK');
    await userEvent.tab();

    await waitFor(() => expect(saved.length).toBeGreaterThan(0));
    expect(last().version).toBe(2);
    expect(last().actionCodes.C?.hire).toEqual(['ADD_CWK']);
    expect(last().actionCodes.C?.rehire).toEqual([]);
  });

  it('adds a row for the next kind of assignment, and takes one away', async () => {
    show();
    await userEvent.type(screen.getByLabelText('Assignment type 1'), 'E');
    await userEvent.click(screen.getByRole('button', { name: '+ Add assignment type' }));
    await userEvent.type(screen.getByLabelText('Assignment type 2'), 'C');
    await userEvent.type(screen.getByLabelText('Assignment type 2 — Termination'), 'CWK_TERM');
    await userEvent.tab();

    await waitFor(() => expect(Object.keys(last().actionCodes)).toEqual(['E', 'C']));
    expect(last().actionCodes.C?.termination).toEqual(['CWK_TERM']);

    await userEvent.click(screen.getByRole('button', { name: 'Remove assignment type 1' }));
    await waitFor(() => expect(Object.keys(last().actionCodes)).toEqual(['C']));
  });

  it('offers what the pod reports without being limited to it', async () => {
    show();
    // The suggestions are a datalist - the browser offers them, and the box
    // still takes anything.
    const values = (id: string) => [...document.querySelectorAll(`#${id} option`)].map((o) => o.getAttribute('value'));
    await waitFor(() => expect(values('misc_pod_types')).toEqual(['E', 'C']));
    expect(values('misc_pod_codes')).toEqual(['ADD_CWK']);

    await userEvent.type(screen.getByLabelText('Assignment type 1'), 'APPRENTICE');
    await userEvent.type(screen.getByLabelText('Assignment type 1 — Hire'), 'ADD_APPR');
    await userEvent.tab();
    await waitFor(() => expect(last().actionCodes.APPRENTICE?.hire).toEqual(['ADD_APPR']));
  });

  it('opens on what was saved before', () => {
    const setUp = {
      ...POD,
      miscSetup: {
        version: 2,
        actionCodes: {
          E: { hire: ['HIRE'], rehire: [], termination: ['TERM'], globalTransfer: [] },
        },
        statusMapping: { rules: [], else: 'INACTIVE' },
      },
    } as unknown as Pod;
    show(setUp);
    expect(screen.getByLabelText('Assignment type 1')).toHaveValue('E');
    expect(screen.getByLabelText('Assignment type 1 — Hire')).toHaveValue('HIRE');
    expect(screen.getByLabelText('Assignment type 1 — Termination')).toHaveValue('TERM');
  });
});
