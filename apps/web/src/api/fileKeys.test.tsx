/* What a business object would push, and the writes that change it.
 *
 * Two queries answer that: the file it has (`bo-dat`) and whether the server
 * would accept it (`/api/uploads/gate`). The gate is worked out on the
 * server from the .dat and the validations behind it, so a write that makes
 * a file - or makes an existing one out of date - has to send the gate back.
 *
 * It did not. Generating the .dat wrote the new file into the cache and told
 * nothing else, so the gate went on answering "Generate the .dat first" and
 * Start upload went on refusing a file that was sitting right there. The
 * only way out was to reload the page, which is what this is about.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useGenerateDat, type DatFile } from './journey';
import { usePushGate } from './uploads';
import { useRunActions } from './runs';

const WS = 1;
const BO = 7;

const DAT: DatFile = {
  id: 11,
  fileName: 'Worker.dat',
  size: 10,
  sha256: 'a'.repeat(64),
  records: 3,
  components: [],
  skipped: [],
  createdBy: 'user',
  createdAt: new Date().toISOString(),
  outOfDate: false,
  staleComponents: [],
};

/** The server's answer, which changes once a .dat exists. */
let blocked: string | null = 'Generate the .dat first';

function fakeApi(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  const method = init?.method ?? 'GET';
  let body: unknown = {};
  if (url.includes('/api/uploads/gate')) {
    body = { blockedReason: blocked };
  } else if (url.includes('/dat') && method === 'POST') {
    // Generating it is what unblocks the gate, on the server.
    blocked = null;
    body = DAT;
  } else if (url.includes('/validate')) {
    blocked = 'Worker.dat is out of date (PersonName changed): generate it again';
    body = { id: 1, status: 'passed', results: [] };
  }
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
}

/** The card and the button, as the business object's screen pairs them. */
function Card() {
  const gate = usePushGate(WS, BO, true);
  const generate = useGenerateDat(WS, BO);
  const runs = useRunActions(WS);
  return (
    <>
      <button type="button" onClick={() => generate.mutate()}>
        Generate HDL
      </button>
      <button type="button" onClick={() => runs.validate.mutate(99)}>
        Validate
      </button>
      <button type="button" disabled={!!gate.data?.blockedReason}>
        Start upload
      </button>
      <span data-testid="why">{gate.data?.blockedReason ?? 'ready'}</span>
    </>
  );
}

function show() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Card />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  blocked = 'Generate the .dat first';
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});
afterEach(() => vi.unstubAllGlobals());

describe('what a business object would push', () => {
  it('lets Start upload go as soon as the .dat is generated, without a reload', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(screen.getByTestId('why')).toHaveTextContent('Generate the .dat first'));
    expect(screen.getByRole('button', { name: 'Start upload' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Generate HDL' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Start upload' })).toBeEnabled());
    expect(screen.getByTestId('why')).toHaveTextContent('ready');
  });

  it('says the file is out of date as soon as a component is validated again', async () => {
    const user = userEvent.setup();
    blocked = null;
    show();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start upload' })).toBeEnabled());

    await user.click(screen.getByRole('button', { name: 'Validate' }));

    // The server would refuse this push now, and the button says so rather
    // than letting it be clicked into an error.
    await waitFor(() => expect(screen.getByTestId('why')).toHaveTextContent('out of date'));
    expect(screen.getByRole('button', { name: 'Start upload' })).toBeDisabled();
  });
});
