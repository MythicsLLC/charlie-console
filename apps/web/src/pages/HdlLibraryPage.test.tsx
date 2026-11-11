/* The HDL Library: a sidebar that chooses what is drawn, the chosen business
 * object's components as a map, and an inspector beside it.
 *
 * The canvas is React Flow, which measures a DOM that jsdom does not lay out;
 * the shims for that are in vitest.setup.ts. What is worth testing here is
 * everything around the drawing - that the sidebar chooses, that every
 * component including the nested ones reaches the canvas, that the inspector
 * describes what was clicked, and that each move sends what the catalog
 * routes expect. Where the nodes end up is `features/catalog/layout.test.ts`,
 * which needs no browser at all.
 */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HdlLibraryPage } from './HdlLibraryPage';

const TEMPLATE = {
  fileName: 'Worker.dat',
  attributeCount: 24,
  uploadedAt: new Date().toISOString(),
  uploadedBy: 'admin',
};

/* Core HR › Worker, with Oracle's own nesting: a Work Relationship holds
   Work Terms, which hold an Assignment. */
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
            name: 'PersonName',
            mandatory: true,
            parentId: null,
            workspaceCount: 2,
            ruleCount: 1,
            attributeCount: 10,
            template: TEMPLATE,
          },
          {
            id: 101,
            name: 'Work Relationship',
            mandatory: false,
            parentId: null,
            workspaceCount: 0,
            ruleCount: 0,
            attributeCount: 5,
            template: TEMPLATE,
          },
          {
            id: 102,
            name: 'Work Terms',
            mandatory: false,
            parentId: 101,
            workspaceCount: 0,
            ruleCount: 0,
            attributeCount: 4,
            template: TEMPLATE,
          },
          {
            id: 103,
            name: 'Assignment',
            mandatory: true,
            parentId: 102,
            workspaceCount: 2,
            ruleCount: 0,
            attributeCount: 5,
            template: TEMPLATE,
          },
          {
            id: 104,
            name: 'Legislative Info',
            mandatory: false,
            parentId: null,
            workspaceCount: 0,
            ruleCount: 0,
            attributeCount: 0,
            template: null,
          },
        ],
      },
      { id: 11, name: 'Organization', components: [] },
    ],
  },
  { id: 2, name: 'Recruiting', businessObjects: [{ id: 20, name: 'JobRequisition', components: [] }] },
];

/** Every write the page made, so a test can say what a move sent. */
let sent: Array<{ method: string; url: string; body: unknown }> = [];

function fakeApi(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  const method = init?.method ?? 'GET';
  if (method !== 'GET') sent.push({ method, url, body: JSON.parse(String(init?.body ?? 'null')) });
  const body = url.includes('/api/catalog') ? CATALOG : url.includes('/api/me') ? { theme: null } : [];
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
}

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <HdlLibraryPage />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

const sidebar = () => screen.getByRole('navigation', { name: 'Modules and business objects' });
const details = () => screen.getByRole('complementary', { name: 'Details' });
/** The drawing itself, once React Flow has loaded - it arrives lazily, with
 *  the rest of the page already on the screen. Scoped to the canvas rather
 *  than the pane around it, which carries the object's name in its heading
 *  too. */
const map = () => screen.findByLabelText('Worker as a map of its components');

/** The sidebar asks for two choices: a module, then one of its objects. The
 *  page opens on the module, so a test that wants the map makes the second
 *  choice itself. */
async function openWorker(): Promise<HTMLElement> {
  // The catalog is fetched, so the sidebar is waited for rather than read.
  const nav = await screen.findByRole('navigation', { name: 'Modules and business objects' });
  fireEvent.click(within(nav).getByText('Worker'));
  return map();
}

/* A node is clicked, not pressed. React Flow drags nodes with d3-drag, which
   reads `event.view.document` the moment a mouse goes down on one, and the
   events user-event sends carry no view in jsdom - so a press on a node threw
   after the assertion had already passed. `onNodeClick` is what these tests
   are about and a plain click is enough to reach it. */
const clickNode = (drawn: HTMLElement, name: string) => fireEvent.click(within(drawn).getByText(name));

beforeEach(() => {
  sent = [];
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the HDL library', () => {
  it('opens on the module, listing what is in it, and draws nothing yet', async () => {
    show();
    // The sidebar asks for a module and then an object; until the second
    // choice there is nothing to draw, so the module says what is in it.
    const inside = await screen.findByRole('region', { name: 'What is in Core HR' });
    expect(within(inside).getByText('Worker')).toBeInTheDocument();
    expect(within(inside).getByText('5 components · 2 nested')).toBeInTheDocument();
    expect(within(inside).getByText('Organization')).toBeInTheDocument();
    expect(screen.queryByLabelText('Worker as a map of its components')).not.toBeInTheDocument();
    // And the module itself is what the inspector describes, so it can be
    // renamed or deleted without an object being chosen first.
    expect(within(details()).getByText('Module')).toBeInTheDocument();
    expect(within(details()).getByText('Business objects')).toBeInTheDocument();
  });

  it('draws the chosen business object, nested components and all', async () => {
    show();
    const drawn = await openWorker();

    // Every component, including the two that are nested - no opening, no
    // scrolling past a list to reach them.
    for (const name of ['PersonName', 'Work Relationship', 'Work Terms', 'Assignment']) {
      expect(await within(drawn).findByText(name)).toBeInTheDocument();
    }
    // The business object is the root of the drawing.
    expect(within(drawn).getByText('Business object')).toBeInTheDocument();
    expect(within(drawn).getByText('Worker')).toBeInTheDocument();
    // Nothing else in the catalog is drawn: one object at a time.
    expect(within(drawn).queryByText('Organization')).not.toBeInTheDocument();
  });

  it('says how much of the catalog is ready, and what is nested here', async () => {
    show();
    await openWorker();
    // Once in the page's own line and once in the inspector, and they agree.
    expect(screen.getAllByText('4 of 5')).toHaveLength(2);
    expect(screen.getByText('5 components · 2 nested')).toBeInTheDocument();
    // A component without a template says so rather than claiming attributes.
    expect(await screen.findByText('Template needed')).toBeInTheDocument();
  });

  it('chooses what is drawn from the sidebar, and never lists components there', async () => {
    const user = userEvent.setup();
    show();
    await openWorker();

    // Two levels only: the map is where components are read.
    expect(within(sidebar()).queryByText('Work Terms')).not.toBeInTheDocument();
    expect(within(sidebar()).getByText('Worker')).toBeInTheDocument();

    await user.click(within(sidebar()).getByText('Recruiting'));
    await user.click(await within(sidebar()).findByText('JobRequisition'));
    // An object with nothing in it says so instead of drawing an empty canvas.
    expect(await screen.findByText(/JobRequisition has no components yet/)).toBeInTheDocument();
  });

  it('describes the business object until something on the map is chosen', async () => {
    show();
    const drawn = await openWorker();

    expect(within(details()).getByText('Business object')).toBeInTheDocument();
    expect(within(details()).getByText('4 of 5')).toBeInTheDocument();

    clickNode(drawn, 'Assignment');
    await waitFor(() => expect(within(details()).getByText('Sits inside')).toBeInTheDocument());
    // Where it sits is a fact about it, and the one a flat list never said.
    expect(within(details()).getByText('Work Terms')).toBeInTheDocument();
    expect(within(details()).getByText('2 workspaces')).toBeInTheDocument();
  });

  it('names each move for what it will do to the chosen component', async () => {
    show();
    const drawn = await openWorker();
    clickNode(drawn, 'Work Terms');

    const where = await screen.findByRole('region', { name: 'Where Work Terms sits' });
    expect(within(where).getByText(/Inside Work Relationship/)).toBeInTheDocument();
    // An only child cannot move among its siblings, and says why.
    expect(within(where).getByRole('button', { name: /Move up/ })).toHaveAttribute(
      'title',
      'Work Terms is already first',
    );
    expect(within(where).getByRole('button', { name: /Move out of Work Relationship/ })).toBeEnabled();
  });

  it('moves a component out of its parent to the level above', async () => {
    const user = userEvent.setup();
    show();
    const drawn = await openWorker();
    clickNode(drawn, 'Assignment');
    await user.click(await screen.findByRole('button', { name: /Move out of Work Terms/ }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.method).toBe('PATCH');
    expect(sent[0]?.url).toContain('/api/catalog/components/103');
    // Work Terms is itself inside Work Relationship, so that is where it goes.
    expect(sent[0]?.body).toEqual({ parentId: 101 });
  });

  it('nests a component inside the one above it', async () => {
    const user = userEvent.setup();
    show();
    const drawn = await openWorker();
    clickNode(drawn, 'Legislative Info');
    await user.click(await screen.findByRole('button', { name: /Nest inside Work Relationship/ }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ parentId: 101 });
  });

  it('reorders among siblings and sends the whole business object', async () => {
    const user = userEvent.setup();
    show();
    const drawn = await openWorker();
    clickNode(drawn, 'Work Relationship');
    await user.click(await screen.findByRole('button', { name: /Move up/ }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.method).toBe('PUT');
    expect(sent[0]?.url).toContain('/api/catalog/business-objects/10/components/order');
    // Every component once, in tree order, with the branch still under its
    // parent - which is how the route reads each one's position.
    expect(sent[0]?.body).toEqual({ ids: [101, 102, 103, 100, 104] });
  });

  it('collapses the catalog to a rail, and brings it back', async () => {
    const user = userEvent.setup();
    show();
    await openWorker();

    await user.click(screen.getByRole('button', { name: 'Hide the catalog' }));
    // The rail keeps the one control that undoes it, and nothing else.
    expect(within(sidebar()).queryByText('Core HR')).not.toBeInTheDocument();
    const back = within(sidebar()).getByRole('button', { name: 'Show the catalog' });

    await user.click(back);
    expect(within(sidebar()).getByText('Core HR')).toBeInTheDocument();
  });

  it('finds a nested component by name and goes straight to it', async () => {
    /* Components are not listed in the sidebar while browsing - they are the
     * map - so a search is the only way to reach one inside an object nobody
     * has opened. */
    const user = userEvent.setup();
    show();
    await screen.findByRole('navigation', { name: 'Modules and business objects' });

    await user.type(screen.getByRole('searchbox', { name: 'Search the catalog' }), 'work terms');
    const hit = await within(sidebar()).findByRole('button', { name: /Work Terms/ });
    expect(hit).toHaveTextContent('Core HR › Worker');

    await user.click(hit);
    // Its object is opened and the component itself is what the panel
    // describes, so the map arrives with it already chosen.
    await screen.findByLabelText('Worker as a map of its components');
    await waitFor(() => expect(within(details()).getByText('Sits inside')).toBeInTheDocument());
    expect(within(details()).getByText('Work Relationship')).toBeInTheDocument();
  });

  it('asks for the template on a component that has none', async () => {
    show();
    const drawn = await openWorker();
    clickNode(drawn, 'Legislative Info');

    expect(await screen.findByRole('button', { name: 'Upload template' })).toBeInTheDocument();
    expect(screen.getByText(/nothing for a workspace to load/)).toBeInTheDocument();
  });
});
