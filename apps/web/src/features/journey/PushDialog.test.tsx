/* Push to cloud, the one dialog that writes into a customer's Oracle HCM.
 *
 * Every reason a push may not start is decided on the server (`/api/uploads/
 * gate`): the feature flags, the pod's password and last Test, a stale .dat,
 * a push already running. The dialog's job is to carry that sentence to the
 * button and to not push when it has one - so that is what is tested here,
 * rather than any opinion of its own about what is allowed. */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PushDialog } from './PushDialog';
import type { BusinessObject, Pod } from '../../api/core';
import type { DatFile } from '../../api/journey';
import type { Upload } from '../../api/uploads';

const BO: BusinessObject = { id: 7, name: 'Worker', components: [] };

const POD: Pod = {
  id: 3,
  name: 'Acme DEV',
  customer: 'Acme',
  env: 'Development',
  baseUrl: 'https://acme-dev.oraclecloud.com',
  serviceAccount: 'HDL_USER',
  secretSet: true,
  secretSetAt: null,
  secretSetBy: '',
  status: 'Connected',
  checkedAt: null,
  checkDetail: '',
  checkedBy: '',
  miscSetup: null,
  miscSummary: '',
  workspaceCount: 1,
  canLoad: true,
};

const DAT: DatFile = {
  id: 11,
  fileName: 'Worker.dat',
  size: 18_000,
  sha256: 'f'.repeat(64),
  records: 72,
  components: [{ id: 1, name: 'Worker', rows: 72, excluded: 0 }],
  skipped: [],
  createdBy: 'user',
  createdAt: new Date().toISOString(),
  outOfDate: false,
  staleComponents: [],
};

const RUNNING: Upload = {
  id: 90,
  workspaceId: 1,
  workspaceName: 'Acme go-live',
  businessObjectId: BO.id,
  businessObject: BO.name,
  module: 'Core HR',
  podId: POD.id,
  podName: POD.name,
  fileName: DAT.fileName,
  status: 'In progress',
  phase: 'import',
  steps: [{ key: 'ucm', label: 'Upload to UCM', state: 'done', finishedAt: null, detail: '' }],
  counts: { records: 72, imported: 40, loaded: 0, errors: 0 },
  contentId: 'UCMFA00123',
  requestId: '',
  error: '',
  startedBy: 'user',
  startedAt: new Date().toISOString(),
  finishedAt: null,
  durationSeconds: null,
  canCancel: false,
  archive: null,
};

/** What the server is answering in this test: the gate's verdict, and the
 *  pushes this business object already has. */
let reason: string | null = null;
let history: Upload[] = [];
/** Every write the dialog made, so a test can say what it sent - and, when it
 *  is blocked, that it sent nothing at all. */
let sent: Array<{ method: string; url: string; body: unknown }> = [];

function fakeApi(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  const method = init?.method ?? 'GET';
  if (method !== 'GET') sent.push({ method, url, body: JSON.parse(String(init?.body ?? 'null')) });
  const body = url.includes('/api/uploads/gate')
    ? { blockedReason: reason }
    : method === 'POST'
      ? RUNNING
      : /\/api\/uploads\/\d+$/.test(url)
        ? history[0]
        : history;
  return Promise.resolve(
    new Response(JSON.stringify(body ?? null), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
}

function show(dat: DatFile | null = DAT) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <PushDialog workspaceId={1} bo={BO} pod={POD} dat={dat} onClose={() => {}} />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

const startButton = () => screen.getByRole('button', { name: /Start upload|Uploading/ });

beforeEach(() => {
  reason = null;
  history = [];
  sent = [];
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('starting a push', () => {
  it('sends the waiting file once the server allows it', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(startButton()).toBeEnabled());
    await user.click(startButton());

    await waitFor(() => expect(sent).toHaveLength(1));
    const [only] = sent;
    if (!only) throw new Error('the dialog sent nothing');
    expect(only.method).toBe('POST');
    expect(only.url).toContain('/api/uploads');
    expect(only.body).toEqual({ workspaceId: 1, businessObjectId: BO.id });
  });

  it('refuses with the gate the server named, and pushes nothing', async () => {
    const user = userEvent.setup();
    reason = 'Pushing to a Production pod is turned off (HDL_PUSH_TO_PRODUCTION): Acme PROD';
    show();

    // The sentence is the server's, shown as it was given.
    await waitFor(() => expect(startButton()).toHaveAttribute('title', reason));
    expect(startButton()).toBeDisabled();
    await user.click(startButton());
    expect(sent).toHaveLength(0);
  });

  it('will not start a second push while one is running', async () => {
    history = [RUNNING];
    show();

    await waitFor(() => expect(startButton()).toHaveAttribute('title', 'A push is running'));
    expect(startButton()).toBeDisabled();
    expect(startButton()).toHaveTextContent('Uploading…');
  });

  it('offers Cancel push while Oracle has not taken the data set', async () => {
    history = [{ ...RUNNING, canCancel: true }];
    show();
    expect(await screen.findByRole('button', { name: 'Cancel push' })).toBeInTheDocument();
  });

  it('stops offering Cancel once the data set is submitted', async () => {
    // The load is Oracle's from here; no REST call is invented to stop it.
    history = [{ ...RUNNING, canCancel: false, requestId: '300000123' }];
    show();
    await waitFor(() => expect(startButton()).toHaveAttribute('title', 'A push is running'));
    expect(screen.queryByRole('button', { name: 'Cancel push' })).not.toBeInTheDocument();
  });
});
