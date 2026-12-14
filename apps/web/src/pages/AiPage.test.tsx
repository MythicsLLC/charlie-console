/* The model library: a model's API key, and whose model it is.
 *
 * A model's key is typed here and nowhere else, so what matters is that adding
 * a model sends the key it was given, that editing one does not wipe the stored
 * key just because the box was left alone, and that a model without a key says
 * so in the table rather than failing later when it is asked for SQL.
 *
 * The provider and the endpoint are the same kind of promise: a model is not
 * assumed to be Anthropic's, and the headers a pasted curl left behind survive
 * an edit that never saw them. */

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
  provider: 'anthropic',
  baseUrl: '',
  headers: {},
};

/** Somebody else's model, reached through a gateway that wants a header. */
const UNKEYED = {
  ...KEYED,
  id: 2,
  name: 'Fast Drafter',
  modelId: 'gemini-draft',
  active: false,
  keySet: false,
  provider: 'gemini',
  baseUrl: 'https://gateway.internal/v1',
  headers: { 'x-tenant': 'acme' },
};

let STATUS = {
  configured: true,
  apiKeySet: true,
  note: 'On: SQL Author writes the SQL.',
  lastError: '',
  activeModel: 'claude-opus-5',
  requestsPerHour: 20,
  nlpEnabled: false,
  promptEnabled: false,
};

const FRESH = { ...STATUS };

/** Every write the page made, newest last, so a test can say what was sent. */
let sent: Array<{ method: string; url: string; body: unknown }> = [];

function fakeApi(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  const method = init?.method ?? 'GET';
  if (method !== 'GET') {
    sent.push({ method, url, body: JSON.parse(String(init?.body ?? 'null')) });
  }
  // A write answers with the whole library, as the API does - except the
  // switches, which answer with the whole status, as that endpoint does.
  const body = url.includes('/api/ai/switches')
    ? { ...STATUS, ...(JSON.parse(String(init?.body ?? '{}')) as object) }
    : url.includes('/api/ai/status')
      ? STATUS
      : [KEYED, UNKEYED];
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

// The field, not the tile: a stat tile is a group named by its word now,
// and one of the words on this page is "API key" (`ui/components.tsx`).
const keyBox = () => screen.getByLabelText('API key', { selector: 'input' });

/** The one write the page made, once it has made it. */
/** What the page last sent. The last rather than the only one: a form that
 *  saves itself may write more than once - a field left, then another - and
 *  what these tests are about is what it said, not how many times. */
async function write() {
  await waitFor(() => expect(sent.length).toBeGreaterThan(0));
  const last = sent[sent.length - 1];
  if (!last) throw new Error('the page sent nothing');
  return last;
}

beforeEach(() => {
  sent = [];
  STATUS = { ...FRESH };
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
    // Three boxes typed a character at a time, in the slowest file in the
    // suite: on a loaded machine this one alone runs past the default five
    // seconds, and a flaky test is worse than a slow one.
  }, 20_000);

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
    // A model that exists saves its settings as each box is left; the
    // button that is left is for the key alone.
    await user.tab();

    const call = await write();
    expect(call.method).toBe('PATCH');
    expect(call.body).toMatchObject({ role: 'Rewriting' });
    // No key was typed, so none is sent: the sealed one stays as it is.
    expect(call.body).not.toHaveProperty('apiKey');
  });

  it('goes out under the provider and endpoint it was given', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('SQL Author');

    await user.click(screen.getByRole('button', { name: '+ Add model' }));
    await user.type(screen.getByLabelText('Name'), 'Reviewer');
    await user.selectOptions(screen.getByLabelText('Provider'), 'openai');
    await user.type(screen.getByLabelText('Model id'), 'gpt-test');
    await user.type(screen.getByLabelText('Endpoint'), 'https://gateway.internal/v1');
    await user.type(keyBox(), 'sk-openai');
    await user.click(screen.getByRole('button', { name: 'Add model' }));

    const call = await write();
    expect(call.body).toMatchObject({
      provider: 'openai',
      modelId: 'gpt-test',
      baseUrl: 'https://gateway.internal/v1',
      apiKey: 'sk-openai',
    });
  });

  it('keeps the headers a curl left behind through an edit', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('Fast Drafter');

    await user.click(within(screen.getByRole('row', { name: /Fast Drafter/ })).getByRole('button', { name: 'Edit' }));
    // The form has no editor for them, so it says what it is carrying...
    expect(screen.getByText('x-tenant')).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Good for'));
    await user.type(screen.getByLabelText('Good for'), 'Drafting');
    await user.tab();

    const call = await write();
    expect(call.method).toBe('PATCH');
    expect(call.body).toMatchObject({ provider: 'gemini', baseUrl: 'https://gateway.internal/v1' });
    expect(call.body).toMatchObject({ role: 'Drafting' });
    // ...and keeps them by not sending them at all.
    expect(call.body).not.toHaveProperty('headers');
  });

  it('says whose model each one is, where it is chosen', async () => {
    show();
    await screen.findByText('Fast Drafter');

    const row = screen.getByRole('row', { name: /Fast Drafter/ });
    expect(within(row).getByText(/Google Gemini/)).toBeInTheDocument();
    expect(within(row).getByText(/gateway\.internal/)).toBeInTheDocument();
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

/* What the rule editor offers an author. Two switches rather than one: one
 * spends the active model's key on every attempt, the other spends nothing
 * and reaches a model this server has never been told about. */
describe('what the rule editor offers', () => {
  const nlp = () => screen.getByRole('switch', { name: 'Describe it in plain English' });
  const prompt = () => screen.getByRole('switch', { name: 'Copy prompt' });

  it('shows both off until somebody turns one on', async () => {
    show();
    await screen.findByText('SQL Author');
    expect(nlp()).toHaveAttribute('aria-checked', 'false');
    expect(prompt()).toHaveAttribute('aria-checked', 'false');
  });

  it('throws one switch without touching the other', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('SQL Author');

    await user.click(nlp());
    const call = await write();
    expect(call.method).toBe('PATCH');
    expect(call.url).toContain('/api/ai/switches');
    // The one that was thrown, and nothing about the one that was not: a
    // body that says nothing leaves the other where it is.
    expect(call.body).toEqual({ nlpEnabled: true });
    await waitFor(() => expect(nlp()).toHaveAttribute('aria-checked', 'true'));
    expect(prompt()).toHaveAttribute('aria-checked', 'false');
  });

  it('turns one off again', async () => {
    const user = userEvent.setup();
    STATUS = { ...STATUS, promptEnabled: true };
    show();
    await screen.findByText('SQL Author');

    await waitFor(() => expect(prompt()).toHaveAttribute('aria-checked', 'true'));
    await user.click(prompt());
    expect((await write()).body).toEqual({ promptEnabled: false });
  });

  it('says that describing a rule needs a model with a key behind it', async () => {
    STATUS = { ...STATUS, configured: false, apiKeySet: false };
    show();
    await screen.findByText('SQL Author');
    expect(screen.getByText(/Hidden until a model with a key is active/)).toBeInTheDocument();
  });
});
