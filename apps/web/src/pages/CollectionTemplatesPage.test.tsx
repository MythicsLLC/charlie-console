/* Data collection templates: the catalog's business objects as a table, and
 * one dialog per object.
 *
 * What is worth testing here is who can do what. The file itself is never
 * read by the console, so there is nothing to assert about its contents -
 * but a consultant must be able to download the current workbook and must
 * not be offered the controls that change it, and an administrator's upload
 * has to reach the one path the API takes it on.
 */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Role } from '../api/auth';
import { CollectionTemplatesPage } from './CollectionTemplatesPage';

const WORKER_TEMPLATE = {
  fileName: 'Worker collection.xlsx',
  size: 48 * 1024,
  uploadedBy: 'admin',
  uploadedAt: new Date().toISOString(),
};

/* Core HR holds two objects, one collected and one not; Recruiting holds one
   that nobody has a workbook for yet. */
const MODULES = [
  {
    id: 1,
    name: 'Core HR',
    businessObjects: [
      { id: 10, name: 'Worker', componentCount: 5, template: WORKER_TEMPLATE },
      { id: 11, name: 'Organization', componentCount: 2, template: null },
    ],
  },
  {
    id: 2,
    name: 'Recruiting',
    businessObjects: [{ id: 20, name: 'JobRequisition', componentCount: 0, template: null }],
  },
];

let sent: Array<{ method: string; url: string; isForm: boolean }> = [];
let role: Role = 'admin';

function fakeApi(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  const method = init?.method ?? 'GET';
  if (method !== 'GET') sent.push({ method, url, isForm: init?.body instanceof FormData });
  const body = url.includes('/api/collection-templates')
    ? MODULES
    : url.includes('/api/me')
      ? { id: 1, username: role, displayName: role, role, theme: null, csrfToken: '' }
      : [];
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
}

/* The session is in the cache before the page renders, as it is in the app:
   the shell will not mount a page until `/api/me` has answered
   (`app/routes.tsx`), and `useSignedIn` says so by throwing. */
function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['me'], { id: 1, username: role, displayName: role, role, theme: null, csrfToken: '' });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <CollectionTemplatesPage />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

const coreHr = () => screen.findByRole('region', { name: 'Core HR business objects' });
const rowFor = async (name: string) => within(await coreHr()).getByRole('row', { name: new RegExp(name) });

beforeEach(() => {
  sent = [];
  role = 'admin';
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the data collection templates page', () => {
  it('is the catalog as far as the business object, and says which have a workbook', async () => {
    show();

    const table = await coreHr();
    expect(within(table).getByRole('row', { name: /Worker/ })).toHaveTextContent('Worker collection.xlsx');
    expect(within(table).getByRole('row', { name: /Worker/ })).toHaveTextContent('48 KB');
    // Components are the sheets in the workbook, not rows of their own: the
    // count says what it has to cover and that is all.
    expect(within(table).getByRole('row', { name: /Worker/ })).toHaveTextContent('5 components to collect');
    expect(within(table).getByRole('row', { name: /Organization/ })).toHaveTextContent('None yet');
    // Every module in the catalog, each counting its own.
    expect(await screen.findByRole('region', { name: 'Recruiting business objects' })).toBeInTheDocument();
    expect(screen.getByText('1 of 2 business objects with a template')).toBeInTheDocument();
    // "Waiting" is both a count and the tab that narrows to it: the same
    // word for the same thing.
    expect(screen.getByRole('button', { name: 'Waiting' })).toBeInTheDocument();
  });

  it('shows only what is still waiting when asked', async () => {
    show();
    await coreHr();

    await userEvent.click(screen.getByRole('button', { name: 'Waiting' }));

    const table = await coreHr();
    expect(within(table).queryByRole('row', { name: /Worker/ })).not.toBeInTheDocument();
    expect(within(table).getByRole('row', { name: /Organization/ })).toBeInTheDocument();
  });

  it('offers the current workbook to anyone on staff, and the controls to nobody else', async () => {
    role = 'analyst';
    show();

    await userEvent.click(within(await rowFor('Worker')).getByRole('button', { name: 'Template' }));

    const dialog = await screen.findByRole('dialog', { name: /Worker/ });
    const download = within(dialog).getByRole('link', { name: 'Download' });
    expect(download).toHaveAttribute('href', '/api/collection-templates/10/file');
    expect(download).toHaveAttribute('download', 'Worker collection.xlsx');
    expect(within(dialog).getByText(/added by admin/)).toBeInTheDocument();
    // Nothing a consultant presses can change it.
    expect(within(dialog).queryByRole('button', { name: /Upload|Replace|Delete/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Choose file' })).not.toBeInTheDocument();
  });

  it('does not send a consultant into an empty dialog', async () => {
    role = 'analyst';
    show();

    const button = within(await rowFor('Organization')).getByRole('button', { name: 'Template' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'No template yet — an administrator adds it');
  });

  it('puts an administrator’s chosen file on the object it was opened from', async () => {
    show();

    await userEvent.click(within(await rowFor('Organization')).getByRole('button', { name: 'Add template' }));
    const dialog = await screen.findByRole('dialog', { name: /Organization/ });
    // Nothing to upload until something is chosen, and the button says so.
    const upload = within(dialog).getByRole('button', { name: 'Upload template' });
    expect(upload).toBeDisabled();

    const file = new File(['Name,Code\n'], 'Organization.xlsx');
    await userEvent.upload(within(dialog).getByLabelText('Choose the data collection template for Organization'), file);
    expect(within(dialog).getByText('Organization.xlsx')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Upload template' }));

    await waitFor(() => expect(sent).toHaveLength(1));
    // Multipart, on the object's own path: the bytes never go through JSON.
    expect(sent[0]).toEqual({ method: 'PUT', url: '/api/collection-templates/11', isForm: true });
  });

  it('confirms a delete away from the dialog, naming the file that goes', async () => {
    show();

    await userEvent.click(within(await rowFor('Worker')).getByRole('button', { name: 'Template' }));
    const dialog = await screen.findByRole('dialog', { name: /Worker/ });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete template' }));

    // The dialog gives way to the confirmation rather than stacking under it.
    const confirm = await screen.findByRole('dialog', { name: 'Delete the template for Worker' });
    expect(confirm).toHaveTextContent('Worker collection.xlsx');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: 'DELETE', url: '/api/collection-templates/10', isForm: false });
  });
});
