/* The Logs page's Response column.
 *
 * The column holds the console's reading of what the pod said — "ContentId …",
 * "404 from the pod" — and a reading is no use when the question is why Oracle
 * said that. What matters here is that the answer itself is reachable for any
 * call at any status, that it is fetched when a row is opened rather than
 * carried by the list, and that an answer taken out with the customer's
 * records says so instead of showing an empty box. */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';

import { ShortcutsProvider } from '../lib/ShortcutsProvider';
import { LogsPage } from './LogsPage';

const DATASETS = '/hcmRestApi/resources/11.13.18.05/dataLoadDataSets';

const call = (id: number, status: number | null, summary: string, bytes: number) => ({
  id,
  uploadId: 8,
  method: status === 404 ? 'GET' : 'POST',
  path: status === 404 ? `${DATASETS}/5141932` : `${DATASETS}/action/uploadFile`,
  status,
  summary,
  responseBytes: bytes,
  contentType: bytes ? 'application/json' : '',
  hasResponse: bytes > 0,
  latencyMs: 120,
  at: new Date('2026-10-27T14:35:31Z').toISOString(),
  fileName: 'Worker.dat',
  podName: 'EJIR',
  businessObject: 'Worker',
  workspaceName: 'Acme UAT',
});

const REFUSED = call(3, 404, '404 from the pod: No such data set', 86);
const SENT = call(2, 200, 'ContentId UCMFA04447998', 44);
const SILENT = call(1, null, 'Could not connect', 0);

const BODIES: Record<number, unknown> = {
  3: {
    id: 3,
    text: '{"detail":"No such data set","o:errorCode":"HRC-1234"}',
    size: 86,
    contentType: 'application/json',
    cut: false,
    wiped: false,
  },
  2: { id: 2, text: '', size: 44, contentType: 'application/json', cut: false, wiped: true },
};

/** Every URL the page asked for, so a test can say what it did and did not. */
let asked: string[] = [];

function fakeApi(input: string | URL | Request): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  asked.push(url);
  const body = url.includes('/response') ? BODIES[Number(url.match(/logs\/(\d+)/)?.[1])] : [REFUSED, SENT, SILENT];
  return Promise.resolve(
    new Response(JSON.stringify(body ?? null), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
}

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        {/* As the shell mounts it, so the page's own keys are live. */}
        <ShortcutsProvider>
          <LogsPage />
        </ShortcutsProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  asked = [];
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});

afterEach(() => vi.unstubAllGlobals());

describe('what the pod answered', () => {
  it('is asked for when a row is opened, not carried by the list', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('404 from the pod: No such data set');

    // The list says how much there is to read, and nothing has been fetched.
    expect(screen.getByRole('button', { name: /86 B/ })).toBeInTheDocument();
    expect(asked.some((url) => url.includes('/response'))).toBe(false);

    await user.click(screen.getByRole('button', { name: /86 B/ }));
    await waitFor(() => expect(asked.some((url) => url.endsWith('/api/logs/3/response'))).toBe(true));
    // Laid out to be read, and whole: the code is what an Oracle note is
    // indexed by, and the summary never carried it.
    expect(await screen.findByText(/"o:errorCode": "HRC-1234"/)).toBeInTheDocument();
  });

  it('says so when it went with the customer’s records', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('ContentId UCMFA04447998');

    await user.click(screen.getByRole('button', { name: /44 B/ }));
    expect(await screen.findByText(/records and these answers were cleared/)).toBeInTheDocument();
  });

  it('does not offer a body for a call that never got one', async () => {
    show();
    await screen.findByText('Could not connect');
    expect(screen.getByRole('button', { name: /no body/ })).toBeInTheDocument();
  });
});

describe('the page’s own keys', () => {
  it('narrows to the errors on e, and puts the caret in the filter on /', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('ContentId UCMFA04447998');

    await user.keyboard('e');
    // The one call that went through is out; the refusal and the silence stay.
    await waitFor(() => expect(screen.queryByText('ContentId UCMFA04447998')).not.toBeInTheDocument());
    expect(screen.getByText('404 from the pod: No such data set')).toBeInTheDocument();

    await user.keyboard('e');
    expect(await screen.findByText('ContentId UCMFA04447998')).toBeInTheDocument();

    await user.keyboard('/');
    expect(screen.getByLabelText('Filter the calls')).toHaveFocus();
    // And from there it is a filter box again: the keys are the page's only
    // while nobody is typing into it.
    await user.keyboard('e');
    expect(screen.getByLabelText('Filter the calls')).toHaveValue('e');
    expect(screen.getByText('ContentId UCMFA04447998')).toBeInTheDocument();
  });
});
