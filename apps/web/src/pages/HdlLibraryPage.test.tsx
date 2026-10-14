/* The HDL Library's three lists and the panel under them.
 *
 * What matters is that each list narrows the next, that a component says
 * whether its golden template is in - which is what makes it usable - and
 * that choosing a module or a business object explains what is inside it
 * rather than showing nothing. */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HdlLibraryPage } from './HdlLibraryPage';

const TEMPLATE = {
  fileName: 'Worker.dat',
  attributeCount: 24,
  uploadedAt: new Date().toISOString(),
  uploadedBy: 'admin',
};

const CATALOG = [
  {
    id: 1,
    name: 'Core HR',
    businessObjects: [
      {
        id: 10,
        name: 'Worker',
        components: [
          {
            id: 100,
            name: 'Worker',
            mandatory: true,
            parentId: null,
            workspaceCount: 2,
            ruleCount: 1,
            template: TEMPLATE,
          },
          {
            id: 101,
            name: 'Legislative Info',
            mandatory: false,
            parentId: null,
            workspaceCount: 0,
            ruleCount: 0,
            template: null,
          },
        ],
      },
      { id: 11, name: 'Person', components: [] },
    ],
  },
  { id: 2, name: 'Recruiting', businessObjects: [{ id: 20, name: 'JobRequisition', components: [] }] },
];

const RULES = [
  {
    id: 7,
    name: 'Person number required',
    description: 'Person number must always be present',
    scope: 'component',
    kind: '',
    componentId: 100,
    businessObjectId: null,
    sql: '',
    severity: 'error',
    includeInDat: true,
    reason: '',
    generatedBy: 'manual',
    status: 'approved',
    authorId: 1,
    authorName: 'admin',
    reviewedBy: '',
    reviewNote: '',
    usage: 1,
    updatedAt: new Date().toISOString(),
  },
];

function fakeApi(input: string | URL | Request): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  const body = url.includes('/api/catalog') ? CATALOG : url.includes('/api/rules') ? RULES : [];
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
}

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <HdlLibraryPage />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const column = (name: string) => screen.getByRole('region', { name });
const shelf = () => screen.getByRole('region', { name: 'Places to move what you drag' });
const rows = (name: string) =>
  within(column(name))
    .getAllByRole('button')
    .map((b) => b.textContent ?? '');

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the HDL library', () => {
  it('narrows each list to what the one before it chose', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('Core HR');

    // Nothing is chosen, so there is nothing to show at the next level.
    expect(within(column('Business objects')).getByText('Choose a module.')).toBeInTheDocument();

    await user.click(screen.getByText('Core HR'));
    expect(rows('Business objects').some((r) => r.includes('Worker'))).toBe(true);
    expect(rows('Business objects').some((r) => r.includes('JobRequisition'))).toBe(false);

    await user.click(within(column('Business objects')).getByText('Worker'));
    const components = rows('Components');
    expect(components.some((r) => r.includes('Legislative Info'))).toBe(true);
  });

  it('says whether a component can be used yet', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('Core HR');
    await user.click(screen.getByText('Core HR'));
    await user.click(within(column('Business objects')).getByText('Worker'));

    // The template is what a component's attributes come from, so it is what
    // decides whether there is anything to load.
    const list = rows('Components');
    // The row text opens with the drag handle, so it is matched loosely.
    expect(list.find((r) => r.includes('Worker'))).toContain('Ready to use');
    expect(list.find((r) => r.includes('Legislative Info'))).toContain('Template needed');
  });

  it('asks for the template on a component that has none', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('Core HR');
    await user.click(screen.getByText('Core HR'));
    await user.click(within(column('Business objects')).getByText('Worker'));
    await user.click(within(column('Components')).getByText('Legislative Info'));

    expect(screen.getByRole('button', { name: 'Upload template' })).toBeInTheDocument();
    expect(screen.getByText(/nothing for a workspace to load/)).toBeInTheDocument();
  });

  it('shows what was collected, and nothing that belongs to the Rule Library', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('Core HR');
    await user.click(screen.getByText('Core HR'));
    await user.click(within(column('Business objects')).getByText('Worker'));
    await user.click(within(column('Components')).getByText('Worker'));

    await waitFor(() => expect(screen.getByText('Worker.dat')).toBeInTheDocument());
    expect(screen.getByText(/24 attributes/)).toBeInTheDocument();
    expect(screen.getByText(/2 workspaces/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Replace template' })).toBeInTheDocument();
    // A rule is written and read in the Rule Library. This page is the
    // structures rules are written against, and said both before.
    expect(screen.queryByText('Person number required')).not.toBeInTheDocument();
  });

  it('says what a drag can do before anything is dragged', async () => {
    /* The three moves are reorder, nest, and re-home, and only the first two
     * happen inside a list. The shelf is what makes the third findable: it
     * names every place the row being dragged could go instead. */
    const user = userEvent.setup();
    show();
    await screen.findByText('Core HR');

    // The handle says what dragging that particular row does.
    expect(screen.getByLabelText('Drag Core HR to reorder the modules')).toBeInTheDocument();

    await user.click(screen.getByText('Core HR'));
    // A business object can go to another module, never to its own.
    expect(within(shelf()).getByText('Recruiting')).toBeInTheDocument();
    expect(within(shelf()).queryByText('Core HR')).not.toBeInTheDocument();

    await user.click(within(column('Business objects')).getByText('Worker'));
    // A component can go to another business object, or back out of whatever
    // it is nested under.
    expect(within(shelf()).getByText('Top level')).toBeInTheDocument();
    expect(within(shelf()).getByText('Person')).toBeInTheDocument();
    expect(within(shelf()).getByText('JobRequisition')).toBeInTheDocument();
  });

  it('explains a module and a business object by what is under them', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('Core HR');

    await user.click(screen.getByText('Core HR'));
    // The panel lists them too, with how many components each holds.
    const inside = screen.getByRole('region', { name: 'Business objects of Core HR' });
    expect(within(inside).getByText('2 components')).toBeInTheDocument();

    await user.click(within(column('Business objects')).getByText('Person'));
    // A business object with nothing in it says so and offers to fix that.
    expect(screen.getByText('Nothing here yet.')).toBeInTheDocument();
  });
});
