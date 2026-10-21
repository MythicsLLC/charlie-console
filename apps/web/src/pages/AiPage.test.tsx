/* The model library's API key.
 *
 * A model's key is typed here and nowhere else, so what matters is that adding
 * a model sends the key it was given, that editing one does not wipe the stored
 * key just because the box was left alone, and that a model without a key says
 * so in the table rather than failing later when it is asked for SQL. */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AiPage } from './AiPage';

const KEYED = {
  id: 1,
  name: 'SQL Author',
  modelId: 'claude-opus-5',
  role: 'English to PostgreSQL',
  category: 'writing',
  effort: 'medium',
  maxTokens: 8000,
  active: true,
  createdBy: 'admin',
  createdAt: new Date().toISOString(),
  supportsEffort: true,
  keySet: true,
};

const UNKEYED = { ...KEYED, id: 2, name: 'Fast Drafter', modelId: 'claude-haiku-5-5', active: false, keySet: false };

const STATUS = {
  configured: true,
  apiKeySet: true,
  note: 'On: SQL Author writes the SQL.',
  lastError: '',
  activeModel: 'claude-opus-5',
  requestsPerHour: 20,
};

/** Every write the page made, newest last, so a test can say what was sent. */
let sent: Array<{ method: string; url: string; body: unknown }> = [];

function fakeApi(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  const method = init?.method ?? 'GET';
  if (method !== 'GET') {
    sent.push({ method, url, body: JSON.parse(String(init?.body ?? 'null')) });
  }
  // A write answers with the whole library, as the API does.
  const body = url.includes('/api/ai/status') ? STATUS : [KEYED, UNKEYED];
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
}

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <AiPage />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const keyBox = () => screen.getByLabelText('API key');

/** The one write the page made, once it has made it. */
async function write() {
  await waitFor(() => expect(sent).toHaveLength(1));
  const [only] = sent;
  if (!only) throw new Error('the page sent nothing');
  return only;
}

beforeEach(() => {
  sent = [];
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a model’s API key', () => {
  it('goes with the model when one is added', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('SQL Author');

    await user.click(screen.getByRole('button', { name: '+ Add model' }));
    await user.type(screen.getByLabelText('Name'), 'Reviewer');
    await user.type(screen.getByLabelText('Model id'), 'claude-sonnet-5-5');
    await user.type(keyBox(), 'sk-ant-secret');
    await user.click(screen.getByRole('button', { name: 'Add model' }));

    const call = await write();
    expect(call.method).toBe('POST');
    expect(call.body).toMatchObject({ name: 'Reviewer', modelId: 'claude-sonnet-5-5', apiKey: 'sk-ant-secret' });
  });

  it('is typed in, never read back', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('SQL Author');

    await user.click(within(screen.getByRole('row', { name: /SQL Author/ })).getByRole('button', { name: 'Edit' }));
    // The stored key is not in the browser, so the box opens empty and says
    // what leaving it that way means.
    expect(keyBox()).toHaveValue('');
    expect(keyBox()).toHaveAttribute('placeholder', 'Leave empty to keep the stored key');
    expect(screen.getByText('Stored')).toBeInTheDocument();
  });

  it('is left alone when the box is', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('SQL Author');

    await user.click(within(screen.getByRole('row', { name: /SQL Author/ })).getByRole('button', { name: 'Edit' }));
    await user.clear(screen.getByLabelText('Good for'));
    await user.type(screen.getByLabelText('Good for'), 'Rewriting');
    await user.click(screen.getByRole('button', { name: 'Save model' }));

    const call = await write();
    expect(call.method).toBe('PATCH');
    expect(call.body).toMatchObject({ role: 'Rewriting' });
    // No key was typed, so none is sent: the sealed one stays as it is.
    expect(call.body).not.toHaveProperty('apiKey');
  });

  it('is asked for on a model that has none', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('Fast Drafter');

    // Said in the table, where the model is chosen...
    expect(within(screen.getByRole('row', { name: /Fast Drafter/ })).getByText('No API key')).toBeInTheDocument();
    // ...and again in the form, where it is set.
    await user.click(within(screen.getByRole('row', { name: /Fast Drafter/ })).getByRole('button', { name: 'Edit' }));
    expect(screen.getByText('No key stored')).toBeInTheDocument();
  });
});
