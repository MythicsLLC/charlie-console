/* Data collection templates: the business objects as cards, and one dialog
 * per card.
 *
 * What is worth testing here is who can do what. The file itself is never
 * read by the console, so there is nothing to assert about its contents -
 * but a consultant must be able to download the current workbook and must
 * not be offered the controls that change it or the tree, and an
 * administrator's upload has to reach the one path the API takes it on.
 *
 * The cards are a list, one labelled card per business object, which is what
 * the queries below scope to: a module's list by name, a card inside it by
 * the object's.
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
    position: 0,
    businessObjects: [
      /* Worker is loaded by the HDL Library, Organization is not: it is one
         list of business objects now (a0050), and `componentCount` is the
         only thing this page is told about the other side of the row. */
      { id: 10, moduleId: 1, name: 'Worker', position: 0, template: WORKER_TEMPLATE, componentCount: 6 },
      { id: 11, moduleId: 1, name: 'Organization', position: 1, template: null, componentCount: 0 },
    ],
  },
  {
    id: 2,
    name: 'Recruiting',
    position: 1,
    businessObjects: [{ id: 20, moduleId: 2, name: 'JobRequisition', position: 0, template: null, componentCount: 0 }],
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

const coreHr = () => screen.findByRole('list', { name: 'Core HR business objects' });
const cardFor = async (name: string) => within(await coreHr()).getByRole('listitem', { name });

beforeEach(() => {
  sent = [];
  role = 'admin';
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the data collection templates page', () => {
  it('is modules and business objects, and says which have a workbook', async () => {
    show();

    const cards = await coreHr();
    expect(within(cards).getByRole('listitem', { name: 'Worker' })).toHaveTextContent('Worker collection.xlsx');
    expect(within(cards).getByRole('listitem', { name: 'Worker' })).toHaveTextContent('48 KB');
    // The card says it in a word as well as in a file name.
    expect(within(cards).getByRole('listitem', { name: 'Worker' })).toHaveTextContent('Ready');
    expect(within(cards).getByRole('listitem', { name: 'Organization' })).toHaveTextContent('None yet');
    expect(within(cards).getByRole('listitem', { name: 'Organization' })).toHaveTextContent('Waiting');
    // Every module on the tree, each counting its own.
    expect(await screen.findByRole('list', { name: 'Recruiting business objects' })).toBeInTheDocument();
    expect(screen.getByText('1 of 2 business objects with a template')).toBeInTheDocument();
    // "Waiting" is both a count and the tab that narrows to it: the same
    // word for the same thing.
    expect(screen.getByRole('button', { name: 'Waiting' })).toBeInTheDocument();
  });

  it('shows only what is still waiting when asked', async () => {
    show();
    await coreHr();

    await userEvent.click(screen.getByRole('button', { name: 'Waiting' }));

    const cards = await coreHr();
    expect(within(cards).queryByRole('listitem', { name: 'Worker' })).not.toBeInTheDocument();
    expect(within(cards).getByRole('listitem', { name: 'Organization' })).toBeInTheDocument();
  });

  it('offers the current workbook to anyone on staff, and the controls to nobody else', async () => {
    role = 'analyst';
    show();

    await userEvent.click(within(await cardFor('Worker')).getByRole('button', { name: 'Template' }));

    const dialog = await screen.findByRole('dialog', { name: /Worker/ });
    const download = within(dialog).getByRole('link', { name: 'Download' });
    expect(download).toHaveAttribute('href', '/api/collection-templates/business-objects/10/template/file');
    expect(download).toHaveAttribute('download', 'Worker collection.xlsx');
    expect(within(dialog).getByText(/added by admin/)).toBeInTheDocument();
    // Nothing a consultant presses can change it.
    expect(within(dialog).queryByRole('button', { name: /Upload|Replace|Delete/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Choose file' })).not.toBeInTheDocument();
  });

  it('keeps the tree itself out of a consultant’s hands', async () => {
    role = 'analyst';
    show();
    await coreHr();

    // The list is an administrator's to keep: no way in to add, rename or
    // delete any part of it.
    expect(screen.queryByRole('button', { name: 'New module' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add business object' })).not.toBeInTheDocument();
    expect(within(await cardFor('Worker')).queryByRole('button', { name: /Rename|Delete/ })).not.toBeInTheDocument();
  });

  it('adds a business object to the module it was asked from', async () => {
    show();
    await coreHr();

    const header = screen.getByText('Core HR').closest('.panel-header')!;
    await userEvent.click(within(header as HTMLElement).getByRole('button', { name: 'Add business object' }));

    const dialog = await screen.findByRole('dialog', { name: 'New business object' });
    // One list of business objects, so the dialog says the Library gets it.
    expect(dialog).toHaveTextContent('the HDL Library gets it too');
    await userEvent.type(within(dialog).getByLabelText('Business object name'), 'Joiners and leavers');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add business object' }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: 'POST',
      url: '/api/collection-templates/modules/1/business-objects',
      isForm: false,
    });
  });

  it('says what goes with a business object before it goes', async () => {
    show();

    await userEvent.click(within(await cardFor('Organization')).getByRole('button', { name: 'Delete' }));

    const confirm = await screen.findByRole('dialog', { name: 'Delete Organization' });
    // It is one list of business objects, so the confirmation says the HDL
    // Library's tree loses it too.
    expect(confirm).toHaveTextContent('is not collected any more');
    expect(confirm).toHaveTextContent('HDL Library');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete business object' }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: 'DELETE',
      url: '/api/collection-templates/business-objects/11',
      isForm: false,
    });
  });

  it('will not delete a business object the HDL Library loads', async () => {
    show();

    // One row, two pages: deleting Worker here would take its HDL
    // components with it, and this page cannot show them to you first.
    const remove = within(await cardFor('Worker')).getByRole('button', { name: 'Delete' });
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute('title', expect.stringContaining('HDL Library'));
    // The workbook is still this page's own to take off.
    expect(within(await cardFor('Worker')).getByRole('button', { name: 'Template' })).toBeEnabled();
  });

  it('does not send a consultant into an empty dialog', async () => {
    role = 'analyst';
    show();

    const button = within(await cardFor('Organization')).getByRole('button', { name: 'Template' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'No template yet — an administrator adds it');
  });

  it('puts an administrator’s chosen file on the object it was opened from', async () => {
    show();

    await userEvent.click(within(await cardFor('Organization')).getByRole('button', { name: 'Add template' }));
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
    expect(sent[0]).toEqual({
      method: 'PUT',
      url: '/api/collection-templates/business-objects/11/template',
      isForm: true,
    });
  });

  it('confirms a delete away from the dialog, naming the file that goes', async () => {
    show();

    await userEvent.click(within(await cardFor('Worker')).getByRole('button', { name: 'Template' }));
    const dialog = await screen.findByRole('dialog', { name: /Worker/ });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete template' }));

    // The dialog gives way to the confirmation rather than stacking under it.
    const confirm = await screen.findByRole('dialog', { name: 'Delete the template for Worker' });
    expect(confirm).toHaveTextContent('Worker collection.xlsx');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: 'DELETE',
      url: '/api/collection-templates/business-objects/10/template',
      isForm: false,
    });
  });
});
