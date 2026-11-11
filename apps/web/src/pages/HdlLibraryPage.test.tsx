/* The HDL Library: the catalog as one tree, and the panel beside it.
 *
 * What matters is that the whole shape is on the screen - a sub-component
 * inside its parent, at its own level, without anything being opened first -
 * that a component says whether its golden template is in, which is what
 * makes it usable, and that choosing a row explains what is inside it. The
 * moves that rearrange the catalog are buttons that name what they will do,
 * so what they send is checked here too. */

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

/* Core HR › Worker holds three components, two of them nested: Oracle's own
   Worker is a hierarchy, and the catalog is meant to be its shape. */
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
            attributeCount: 24,
            template: TEMPLATE,
          },
          {
            id: 101,
            name: 'Legislative Info',
            mandatory: false,
            parentId: null,
            workspaceCount: 0,
            ruleCount: 0,
            attributeCount: 0,
            template: null,
          },
          // Inside Worker.
          {
            id: 102,
            name: 'Work Relationship',
            mandatory: false,
            parentId: 100,
            workspaceCount: 0,
            ruleCount: 0,
            attributeCount: 8,
            template: TEMPLATE,
          },
          // And inside that one: two levels, so the tree is a tree.
          {
            id: 103,
            name: 'Work Terms',
            mandatory: false,
            parentId: 102,
            workspaceCount: 0,
            ruleCount: 0,
            attributeCount: 6,
            template: TEMPLATE,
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
    moduleId: null,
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

/** Every write the page made, so a test can say what a move sent. */
let sent: Array<{ method: string; url: string; body: unknown }> = [];

function fakeApi(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  const method = init?.method ?? 'GET';
  if (method !== 'GET') sent.push({ method, url, body: JSON.parse(String(init?.body ?? 'null')) });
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

const tree = () => screen.getByRole('tree');
/** One row of the tree by its name. The row carries a kind chip and its
 *  counts as well, so it is found by the text and climbed to. */
const row = (name: string, lvl?: string): HTMLElement => {
  const found = within(tree())
    .getAllByText(name)
    .map((e) => e.closest('[role="treeitem"]'))
    .filter((r): r is HTMLElement => !!r && (!lvl || r.getAttribute('aria-level') === lvl));
  const first = found[0];
  if (!first) throw new Error(`${name}${lvl ? ` at level ${lvl}` : ''} is not in the tree`);
  return first;
};
const level = (name: string): string | null => row(name).getAttribute('aria-level');
/** The panel beside the tree. Scoped, because a name it shows is usually in
 *  the tree as well. */
const detail = () => screen.getByRole('region', { name: 'Details' });

beforeEach(() => {
  sent = [];
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the HDL library', () => {
  it('shows the whole catalog at once, with each component inside its parent', async () => {
    /* The point of the page. The three-column version put components in the
     * last of three lists, which meant two clicks before a sub-component was
     * on the screen at all - and then it was an indent in a narrow column. */
    show();
    await screen.findByText('Core HR');

    // Nothing was clicked: the module, its objects and every component are
    // already there.
    expect(level('Core HR')).toBe('1');
    expect(level('Person')).toBe('2');
    expect(level('Legislative Info')).toBe('3');
    // And the nesting is the tree's own, two levels deep.
    expect(level('Work Relationship')).toBe('4');
    expect(level('Work Terms')).toBe('5');

    // Each row says what kind of thing it is, so three kinds at three
    // indents do not read as one kind at three indents.
    expect(within(row('Core HR')).getByText('Module')).toBeInTheDocument();
    expect(within(row('Person')).getByText('Object')).toBeInTheDocument();
    expect(within(row('Work Terms')).getByText('Component')).toBeInTheDocument();
  });

  it('says whether a component can be used yet, and counts it up the tree', async () => {
    show();
    await screen.findByText('Core HR');

    // The template is what a component's attributes come from, so it is what
    // decides whether there is anything to load.
    expect(within(row('Work Relationship')).getByText('8 attributes')).toBeInTheDocument();
    expect(within(row('Legislative Info')).getByText('no attributes yet')).toBeInTheDocument();
    // A module totals its whole subtree, so an unfinished corner of the
    // catalog shows from the top without anything being opened.
    expect(within(row('Core HR')).getByText('3/4 ready')).toBeInTheDocument();
    // The Worker business object, not the Worker component inside it.
    expect(within(row('Worker', '2')).getByText('3/4 ready')).toBeInTheDocument();
    expect(within(row('Worker', '3')).getByText('24 attributes')).toBeInTheDocument();
  });

  it('asks for the template on a component that has none', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('Core HR');
    await user.click(within(tree()).getByText('Legislative Info'));

    expect(screen.getByRole('button', { name: 'Upload template' })).toBeInTheDocument();
    expect(screen.getByText(/nothing for a workspace to load/)).toBeInTheDocument();
  });

  it('shows what was collected, and nothing that belongs to the Rule Library', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('Core HR');
    await user.click(within(tree()).getByText('Work Relationship'));

    await waitFor(() => expect(within(detail()).getByText('Worker.dat')).toBeInTheDocument());
    expect(within(detail()).getByText(/24 attributes/)).toBeInTheDocument();
    expect(within(detail()).getByRole('button', { name: 'Replace template' })).toBeInTheDocument();
    // Where it sits is a fact about it, and the one the old page never said.
    const facts = within(detail()).getByLabelText('Work Relationship details');
    expect(within(facts).getByText('Sits inside')).toBeInTheDocument();
    expect(within(facts).getByText('Worker')).toBeInTheDocument();
    // A rule is written and read in the Rule Library. This page is the
    // structures rules are written against, and said both before.
    expect(screen.queryByText('Person number required')).not.toBeInTheDocument();
  });

  it('folds what is inside a row away, and back', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('Core HR');

    await user.click(within(tree()).getByRole('button', { name: 'Collapse Work Relationship' }));
    expect(within(tree()).queryByText('Work Terms')).not.toBeInTheDocument();
    // Its parent is still there: only what was inside it went.
    expect(within(tree()).getByText('Work Relationship')).toBeInTheDocument();

    await user.click(within(tree()).getByRole('button', { name: 'Expand Work Relationship' }));
    expect(within(tree()).getByText('Work Terms')).toBeInTheDocument();

    // A whole module folds the same way, taking everything under it.
    await user.click(within(tree()).getByRole('button', { name: 'Collapse Core HR' }));
    expect(within(tree()).queryByText('Legislative Info')).not.toBeInTheDocument();
    expect(within(tree()).getByText('Recruiting')).toBeInTheDocument();
  });

  it('explains a row by what is inside it, nested the same way', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('Core HR');

    await user.click(within(tree()).getByText('Core HR'));
    const objects = screen.getByRole('region', { name: 'Business objects of Core HR' });
    // Everything beneath it, not only the level below: the components are in
    // there too, under the object they belong to.
    expect(within(objects).getByText('Person')).toBeInTheDocument();
    expect(within(objects).getByText('Work Terms')).toBeInTheDocument();

    // A component's panel is its sub-components.
    await user.click(within(tree()).getByText('Work Relationship'));
    const subs = screen.getByRole('region', { name: 'Sub-components of Work Relationship' });
    expect(within(subs).getByText('Work Terms')).toBeInTheDocument();

    // And one with nothing in it says so and offers to fix that.
    await user.click(within(tree()).getByText('Person'));
    expect(screen.getByText('Nothing inside it yet.')).toBeInTheDocument();
  });

  it('finds a sub-component by name and keeps what it sits inside', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('Core HR');

    await user.type(screen.getByRole('searchbox', { name: 'Search the catalog' }), 'work terms');
    // The match, and the trail down to it, so it can be reached.
    expect(within(tree()).getByText('Work Terms')).toBeInTheDocument();
    expect(within(tree()).getByText('Work Relationship')).toBeInTheDocument();
    expect(within(tree()).getByText('Core HR')).toBeInTheDocument();
    // Nothing else.
    expect(within(tree()).queryByText('Legislative Info')).not.toBeInTheDocument();
    expect(within(tree()).queryByText('Recruiting')).not.toBeInTheDocument();
  });

  it('names what each move will do, and refuses the ones with nowhere to go', async () => {
    /* The old page did all of this by dragging: a handle to find, and a drop
     * that meant "reorder" between two rows and "nest inside" on top of one,
     * with no way to know which until you let go. */
    const user = userEvent.setup();
    show();
    await screen.findByText('Core HR');
    await user.click(within(tree()).getByText('Work Terms'));

    const where = screen.getByRole('region', { name: 'Where Work Terms sits' });
    expect(within(where).getByText(/Inside Work Relationship, in this order/)).toBeInTheDocument();
    // The only one of its kind inside its parent, so it moves nowhere among
    // its siblings - and the buttons say why rather than being merely grey.
    expect(within(where).getByRole('button', { name: /Move up/ })).toHaveAttribute(
      'title',
      'Work Terms is already first',
    );
    expect(within(where).getByRole('button', { name: /Move down/ })).toBeDisabled();
    // Out of its parent is the one that is open to it, and it is named.
    expect(within(where).getByRole('button', { name: /Move out of Work Relationship/ })).toBeEnabled();
  });

  it('moves a component out of its parent to the level above', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('Core HR');
    await user.click(within(tree()).getByText('Work Terms'));
    await user.click(screen.getByRole('button', { name: /Move out of Work Relationship/ }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.method).toBe('PATCH');
    expect(sent[0]?.url).toContain('/api/catalog/components/103');
    // Up one level, to where its parent sits - not all the way to the top.
    // Work Relationship is itself inside Worker, so that is where it lands.
    expect(sent[0]?.body).toEqual({ parentId: 100 });
  });

  it('nests a component inside the row above it', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('Core HR');
    await user.click(within(tree()).getByText('Legislative Info'));
    await user.click(screen.getByRole('button', { name: /Nest inside Worker/ }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ parentId: 100 });
  });

  it('reorders a component among its own siblings, and sends the whole object', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('Core HR');
    await user.click(within(tree()).getByText('Legislative Info'));
    await user.click(screen.getByRole('button', { name: /Move up/ }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.method).toBe('PUT');
    expect(sent[0]?.url).toContain('/api/catalog/business-objects/10/components/order');
    // The route takes every component of the object exactly once and reads
    // each one's place from where it sits among its siblings - so the moved
    // pair comes back in tree order, with the nested ones still under theirs.
    expect(sent[0]?.body).toEqual({ ids: [101, 100, 102, 103] });
  });
});
