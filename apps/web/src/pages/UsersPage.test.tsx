/* Adding somebody, and the invitation that lets them in.
 *
 * Adding a person in charlie and letting them into Clerk used to be two jobs,
 * and only the first was this console's: the person then met Clerk's own
 * sign-up form and typed in again what an administrator had just typed here.
 * What matters now is that one act does both, that the page says so before it
 * is pressed, and that somebody who has been asked and has not yet arrived can
 * be told apart from somebody who is in.
 */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MemoryRouter } from 'react-router';

import { UsersPage } from './UsersPage';

const ME = {
  id: 1,
  username: 'admin',
  displayName: 'admin',
  role: 'admin',
  theme: null,
  csrfToken: 'csrf',
};

const ADMIN = {
  id: 1,
  username: 'admin',
  displayName: 'admin',
  email: 'admin@mythics.example',
  role: 'admin',
  active: true,
  ssoLinked: true,
  invited: false,
  workspaceIds: [],
  loadPodIds: [],
  customerPodIds: [],
};

/** Added and emailed, and not yet arrived. */
const ASKED = {
  ...ADMIN,
  id: 2,
  username: 'new.analyst',
  displayName: 'new.analyst',
  email: 'new.analyst@customer.example',
  role: 'analyst',
  ssoLinked: false,
  invited: true,
};

let mode = 'clerk';
let sent: Array<{ method: string; url: string; body: unknown }> = [];

function fakeApi(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  const method = init?.method ?? 'GET';
  if (method !== 'GET') sent.push({ method, url, body: JSON.parse(String(init?.body ?? 'null')) });

  const body = url.includes('/api/auth/config')
    ? { mode, devUsers: [], clerkPublishableKey: '' }
    : url.includes('/api/auth/me')
      ? ME
      : url.includes('/api/users')
        ? [ADMIN, ASKED]
        : [];
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
}

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['me'], ME);
  render(
    <MemoryRouter initialEntries={['/users']}>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <UsersPage />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mode = 'clerk';
  sent = [];
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});
afterEach(() => vi.unstubAllGlobals());

describe('adding somebody', () => {
  it('says that adding them is what invites them', async () => {
    show();
    await userEvent.click(await screen.findByRole('button', { name: '+ Add user' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('They are emailed an invitation to this address');
    // The button says what pressing it does, which is more than adding a row.
    expect(within(dialog).getByRole('button', { name: 'Add and invite' })).toBeInTheDocument();
  });

  it('does not promise an email where there is no Clerk to send one', async () => {
    mode = 'dev';
    show();
    await userEvent.click(await screen.findByRole('button', { name: '+ Add user' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog).toHaveTextContent('They sign in with SSO as this address'));
    expect(within(dialog).getByRole('button', { name: 'Add user' })).toBeInTheDocument();
  });
});

describe('somebody who has been asked', () => {
  it('is marked, so "why can they not get in" has an answer on the page', async () => {
    show();
    const row = (await screen.findAllByRole('row')).find((r) => r.textContent?.includes('new.analyst'));
    expect(row).toBeDefined();
    expect(within(row!).getByText('Invited')).toBeInTheDocument();
  });

  it('can be sent the mail again', async () => {
    show();
    const row = (await screen.findAllByRole('row')).find((r) => r.textContent?.includes('new.analyst'));
    await userEvent.click(within(row!).getByRole('button', { name: 'Resend invite' }));
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    expect(sent[0]).toMatchObject({ method: 'POST', url: expect.stringContaining('/api/users/2/invite') });
  });

  it('is not offered to somebody who has already signed in', async () => {
    show();
    const row = (await screen.findAllByRole('row')).find((r) => r.textContent?.includes('admin'));
    expect(within(row!).queryByRole('button', { name: 'Resend invite' })).toBeNull();
  });
});
