/* Accepting an invitation.
 *
 * The whole point of this page is what it does NOT ask for. An invited person
 * used to meet Clerk's own sign-up form and fill in by hand what an
 * administrator had just typed in charlie - and, with organizations turned on
 * in the Clerk instance, was asked for one charlie has no notion of. So what
 * these check is that the address comes off the ticket and cannot be typed,
 * that a password is the only thing asked for, and that when Clerk does want
 * something this page cannot supply it says so in words that name who can fix
 * it, rather than rendering a form nobody can finish.
 */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The sign-up Clerk hands back, as the future API shapes it. */
const signUp = {
  status: 'missing_requirements' as string,
  emailAddress: null as string | null,
  missingFields: [] as string[],
  ticket: vi.fn(),
  create: vi.fn(),
  finalize: vi.fn(),
};
const getToken = vi.fn();

vi.mock('@clerk/react', () => ({
  useSignUp: () => ({ signUp }),
  useAuth: () => ({ getToken }),
}));
vi.mock('../app/clerkSession', () => ({ CLERK_KEY: 'pk_test_x', CLERK_PROXY_URL: undefined }));

const { default: AcceptPage } = await import('./AcceptPage');

function show(url = '/accept?__clerk_ticket=tkt_1') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter initialEntries={[url]}>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <AcceptPage />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  signUp.status = 'missing_requirements';
  signUp.emailAddress = 'new.analyst@customer.example';
  signUp.missingFields = ['password'];
  signUp.ticket.mockResolvedValue({ error: null });
  signUp.create.mockResolvedValue({ error: null });
  signUp.finalize.mockResolvedValue({ error: null });
  getToken.mockResolvedValue('clerk-token');
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(null), { status: 401, headers: { 'content-type': 'application/json' } }),
      ),
    ),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('an invited person', () => {
  it('is asked for a password and nothing else', async () => {
    show();
    await screen.findByLabelText('Create a password');
    await screen.findByLabelText('Type it again');
    // The address is shown, never typed: the invitation is for this one.
    expect(await screen.findByText('new.analyst@customer.example')).toBeInTheDocument();
    expect(screen.queryByLabelText('Email', { selector: 'input' })).toBeNull();
    // Nothing of Clerk's own sign-up: no name, no organization, no code.
    expect(screen.queryByLabelText(/organization/i)).toBeNull();
    expect(screen.queryByLabelText(/first name/i)).toBeNull();
  });

  it('opens the sign-up with the ticket out of the link', async () => {
    show();
    await waitFor(() => expect(signUp.ticket).toHaveBeenCalledWith({ ticket: 'tkt_1' }));
  });

  it('is told when the two passwords differ, before anything is sent', async () => {
    show();
    await userEvent.type(await screen.findByLabelText('Create a password'), 'correct horse');
    await userEvent.type(screen.getByLabelText('Type it again'), 'battery staple');
    await userEvent.click(screen.getByRole('button', { name: 'Set password and sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The two passwords are not the same');
    expect(signUp.create).not.toHaveBeenCalled();
  });

  it('sends the ticket with the password, so the account is the invited one', async () => {
    signUp.status = 'complete';
    show();
    await userEvent.type(await screen.findByLabelText('Create a password'), 'correct horse');
    await userEvent.type(screen.getByLabelText('Type it again'), 'correct horse');
    await userEvent.click(screen.getByRole('button', { name: 'Set password and sign in' }));
    await waitFor(() =>
      expect(signUp.create).toHaveBeenCalledWith({
        strategy: 'ticket',
        ticket: 'tkt_1',
        password: 'correct horse',
      }),
    );
    // And straight on in, rather than back to a sign-in form.
    await waitFor(() => expect(signUp.finalize).toHaveBeenCalled());
  });
});

describe('when the link or the instance is wrong', () => {
  it('says so when the ticket is missing rather than showing an empty form', async () => {
    show('/accept');
    expect(await screen.findByRole('alert')).toHaveTextContent('This link is missing its invitation');
    expect(screen.queryByLabelText('Create a password')).toBeNull();
  });

  it('passes on what Clerk says about a spent invitation', async () => {
    // Clerk's future API hands back a ClerkError: an Error with a
    // longMessage, not an array of them.
    signUp.ticket.mockResolvedValue({
      error: Object.assign(new Error('expired'), { longMessage: 'That invitation has expired.' }),
    });
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('That invitation has expired');
  });

  it('names the field charlie cannot supply, and who can turn it off', async () => {
    // Organizations turned on in the Clerk instance: charlie has no notion of
    // a Clerk organization, so no form here can get past this.
    signUp.missingFields = ['password', 'organization'];
    show();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Clerk also wants an organization');
    expect(await screen.findByText(/Clerk dashboard, under sign-up/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Create a password')).toBeNull();
  });
});
