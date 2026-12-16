/* The library as a table: what a row is, what the keyboard does to it, and
 * what a tickful of rules is for.
 *
 * The thing this design has to get right and the column before it could not
 * is that reading and opening are two different acts. The arrows walk the
 * table — which is reading, and must not fetch a rule — and Enter or a click
 * is what opens the one they stopped on. Everything else here is behaviour
 * the column had and the table keeps: the ticks that are not the selection,
 * the row's own menu, and a bar that offers only what it will really do.
 */

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { Me } from '../../api/auth';
import type { ComponentPath, Module, Rule } from '../../api/core';
import { NEWEST_FIRST, NO_FILTERS, type RuleFilters, type RuleOrder } from './library';
import { RuleTable, type RuleRowActions } from './RuleTable';

const BASE: Rule = {
  id: 1,
  name: 'Person number required',
  description: 'Person number must always be present',
  scope: 'component',
  kind: '',
  componentId: 10,
  businessObjectId: null,
  moduleId: null,
  sql: 'SELECT 1',
  binds: [],
  severity: 'error',
  includeInDat: false,
  reason: '',
  generatedBy: 'manual',
  status: 'approved',
  authorId: 7,
  authorName: 'priya',
  reviewedBy: '',
  reviewNote: '',
  testedAt: null,
  testedBy: '',
  testedWorkspaceId: null,
  testedWorkspaceName: '',
  usage: 0,
  updatedAt: '2026-11-02T09:00:00Z',
};

const module_: Module = {
  id: 1,
  name: 'Core HR',
  businessObjects: [
    {
      id: 5,
      name: 'Worker',
      components: [
        {
          id: 10,
          name: 'PersonName',
          mandatory: true,
          parentId: null,
          workspaceCount: 1,
          ruleCount: 1,
          attributeCount: 4,
          template: null,
        },
      ],
    },
  ],
};
const bo = module_.businessObjects[0]!;
const ENTRIES: ComponentPath[] = bo.components.map((component) => ({ module: module_, businessObject: bo, component }));
const RULES: Rule[] = [BASE, { ...BASE, id: 2, name: 'Nationality is a known country' }];

/** Its author, who may edit and delete it while it is a draft. */
const PRIYA: Me = { id: 7, username: 'priya', displayName: 'Priya', role: 'analyst', theme: null, csrfToken: '' };
const ADMIN: Me = { id: 1, username: 'admin', displayName: 'admin', role: 'admin', theme: null, csrfToken: '' };

const noActions = (): RuleRowActions => ({
  onViewSql: vi.fn(),
  onTest: vi.fn(),
  onClone: vi.fn(),
  onExport: vi.fn(),
  onCopyFile: vi.fn(),
  onEdit: vi.fn(),
  onDelete: vi.fn(),
});

function Harness({
  onSelect = () => {},
  onOpen = () => {},
  rules = RULES,
  shown = RULES,
  filters = NO_FILTERS,
  onFilters = () => {},
  order = NEWEST_FIRST,
  onOrder = () => {},
  // The table itself is what most of these are about, so they start past
  // the question the page opens on. The tests for that are at the end.
  showAll = true,
  onShowAll = () => {},
  me = PRIYA,
  actions = noActions(),
  selected = null,
  picked = new Set<number>(),
  onPicked = () => {},
  onCopyPicked = () => {},
  onApprovePicked = () => {},
  onDeletePicked = () => {},
}: {
  onSelect?: (id: number) => void;
  onOpen?: (id: number) => void;
  rules?: Rule[];
  shown?: Rule[];
  filters?: RuleFilters;
  onFilters?: (next: RuleFilters) => void;
  order?: RuleOrder;
  onOrder?: (next: RuleOrder) => void;
  showAll?: boolean;
  onShowAll?: (next: boolean) => void;
  me?: Me;
  actions?: RuleRowActions;
  selected?: number | null;
  picked?: ReadonlySet<number>;
  onPicked?: (next: Set<number>) => void;
  onCopyPicked?: () => void;
  onApprovePicked?: (rules: Rule[]) => void;
  onDeletePicked?: (rules: Rule[]) => void;
}) {
  return (
    <RuleTable
      rules={rules}
      shown={shown}
      entries={ENTRIES}
      selected={selected}
      onSelect={onSelect}
      onOpen={onOpen}
      filters={filters}
      onFilters={onFilters}
      order={order}
      onOrder={onOrder}
      showAll={showAll}
      onShowAll={onShowAll}
      onNew={() => {}}
      picked={picked}
      onPicked={onPicked}
      exportHref={`/api/rules/export?${[...picked].map((id) => `ids=${id}`).join('&')}`}
      onCopyPicked={onCopyPicked}
      onApprovePicked={onApprovePicked}
      onDeletePicked={onDeletePicked}
      me={me}
      actions={actions}
    />
  );
}

const grid = () => screen.getByRole('grid', { name: 'Rules' });

describe('reading the table, and opening a rule out of it', () => {
  it('opens the rule a row is clicked on', async () => {
    const onOpen = vi.fn();
    render(<Harness onOpen={onOpen} />);
    await userEvent.click(screen.getByText('Nationality is a known country'));
    expect(onOpen).toHaveBeenCalledWith(2);
  });

  it('walks the rows with the arrows without opening any of them', async () => {
    // The whole point of the two being separate: a table of four hundred
    // rules walked with the arrows must not fetch four hundred rules.
    const onSelect = vi.fn();
    const onOpen = vi.fn();
    render(<Harness onSelect={onSelect} onOpen={onOpen} selected={1} />);
    grid().focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(onSelect).toHaveBeenCalledWith(2);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('opens the row the arrows stopped on with Enter', async () => {
    const onOpen = vi.fn();
    render(<Harness onOpen={onOpen} selected={2} />);
    grid().focus();
    await userEvent.keyboard('{Enter}');
    expect(onOpen).toHaveBeenCalledWith(2);
  });

  it('jumps to the ends with Home and End', async () => {
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} selected={1} />);
    grid().focus();
    await userEvent.keyboard('{End}');
    expect(onSelect).toHaveBeenLastCalledWith(2);
    await userEvent.keyboard('{Home}');
    expect(onSelect).toHaveBeenLastCalledWith(1);
  });

  it('is one tab stop, and says which row it is standing on', () => {
    render(<Harness selected={2} />);
    expect(grid()).toHaveAttribute('tabindex', '0');
    expect(grid()).toHaveAttribute('aria-activedescendant', 'rule-row-2');
  });
});

describe('the columns that sort', () => {
  it('starts a column the way its own question is asked', async () => {
    const onOrder = vi.fn();
    render(<Harness onOrder={onOrder} />);
    // Last tested: oldest first, because the rule nobody has run is the one
    // being looked for.
    await userEvent.click(screen.getByRole('button', { name: /Last tested/ }));
    expect(onOrder).toHaveBeenCalledWith({ by: 'tested', desc: false });
    // Used in: most first.
    await userEvent.click(screen.getByRole('button', { name: /Used in/ }));
    expect(onOrder).toHaveBeenLastCalledWith({ by: 'usage', desc: true });
  });

  it('turns the column that is already sorting round, rather than starting it again', async () => {
    const onOrder = vi.fn();
    render(<Harness order={{ by: 'name', desc: false }} onOrder={onOrder} />);
    await userEvent.click(screen.getByRole('button', { name: /Rule/ }));
    expect(onOrder).toHaveBeenCalledWith({ by: 'name', desc: true });
  });

  it('says which column is sorting, and which way, to a screen reader too', () => {
    render(<Harness order={{ by: 'name', desc: true }} />);
    expect(screen.getByRole('columnheader', { name: /Rule/ })).toHaveAttribute('aria-sort', 'descending');
    expect(screen.getByRole('columnheader', { name: /State/ })).toHaveAttribute('aria-sort', 'none');
  });
});

describe('the lenses', () => {
  it('counts the library and says which one is standing', () => {
    const waiting = [BASE, { ...BASE, id: 2, name: 'Waiting', status: 'configured' as const }];
    render(<Harness rules={waiting} shown={waiting} filters={{ ...NO_FILTERS, status: 'configured' }} />);
    expect(screen.getByRole('tab', { name: /Needs approval 1/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /All 2/ })).toHaveAttribute('aria-selected', 'false');
  });

  it('sets only the two fields a lens owns, leaving the finder standing', async () => {
    // The lens is where a rule is in its life; the search is what it is
    // about. Choosing one must not throw the other away.
    const onFilters = vi.fn();
    render(<Harness filters={{ ...NO_FILTERS, search: 'person' }} onFilters={onFilters} />);
    await userEvent.click(screen.getByRole('tab', { name: /Drafts/ }));
    expect(onFilters).toHaveBeenCalledWith({ ...NO_FILTERS, search: 'person', status: 'draft', tested: '' });
  });
});

describe('narrowing it by what a rule is about', () => {
  it('offers only what something is filed under', () => {
    render(<Harness />);
    const owner = screen.getByLabelText('Written by');
    expect(within(owner).getByRole('option', { name: 'priya' })).toBeInTheDocument();
    expect(within(owner).queryByRole('option', { name: 'dan' })).toBeNull();
  });

  it('asks where in the catalog as three questions, not one list of every place', () => {
    // Three hundred rules over hundreds of components: one picker of every
    // place at once cannot be read, and cannot say "all of Core HR".
    render(<Harness />);
    expect(screen.getByLabelText('Module')).toBeInTheDocument();
    expect(screen.getByLabelText('Business object')).toBeInTheDocument();
    expect(screen.getByLabelText('Component')).toBeInTheDocument();
  });

  it('drops the component when the module above it changes', async () => {
    const onFilters = vi.fn();
    render(<Harness filters={{ ...NO_FILTERS, module: 'Core HR', reach: 'PersonName' }} onFilters={onFilters} />);
    await userEvent.selectOptions(screen.getByLabelText('Module'), '');
    expect(onFilters).toHaveBeenCalledWith(expect.objectContaining({ module: '', object: '', reach: '' }));
  });

  it('clears the finder without touching the lens', async () => {
    const onFilters = vi.fn();
    render(
      <Harness filters={{ ...NO_FILTERS, status: 'draft', search: 'x', reach: 'PersonName' }} onFilters={onFilters} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onFilters).toHaveBeenCalledWith({ ...NO_FILTERS, status: 'draft' });
  });

  it('offers the way out of a search that found nothing, not a new rule', async () => {
    const onFilters = vi.fn();
    render(<Harness shown={[]} filters={{ ...NO_FILTERS, search: 'zzz' }} onFilters={onFilters} />);
    expect(screen.getByText('No rule matches that.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ New rule' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    expect(onFilters).toHaveBeenCalledWith(NO_FILTERS);
  });

  it('offers a first rule where there are none at all', () => {
    render(<Harness rules={[]} shown={[]} />);
    expect(screen.getByText('No rules yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+ New rule' })).toBeInTheDocument();
  });
});

describe('a row’s own menu', () => {
  const open = async (name: string, me: Me = PRIYA, rules = RULES) => {
    const actions = noActions();
    render(<Harness me={me} actions={actions} rules={rules} shown={rules} selected={2} />);
    await userEvent.pointer({ keys: '[MouseRight]', target: screen.getByRole('row', { name: new RegExp(name) }) });
    return actions;
  };
  const items = () =>
    within(screen.getByRole('menu'))
      .getAllByRole('menuitem')
      .map((item) => item.textContent?.replace(/^[^\w]+/, ''));

  it('offers all seven on a rule its author may still change', async () => {
    await open('Nationality', PRIYA, [
      BASE,
      { ...BASE, id: 2, name: 'Nationality is a known country', status: 'draft' },
    ]);
    expect(items()).toEqual(['View SQL', 'Run test', 'Clone', 'Export', 'Copy as JSON', 'Edit', 'Delete']);
  });

  it('drops Edit and Delete for somebody who may not change the rule', async () => {
    await open('Nationality', { ...PRIYA, id: 99 });
    expect(items()).toEqual(['View SQL', 'Run test', 'Clone', 'Export', 'Copy as JSON']);
  });

  it('drops the three ways out on a built-in rule, which has no text of its own', async () => {
    await open('Required Values', PRIYA, [{ ...BASE, id: 2, name: 'Required Values', scope: 'common' }]);
    expect(items()).toEqual(['View SQL', 'Run test']);
  });

  it('acts on the rule it was opened on, and hands it over whole', async () => {
    const actions = await open('Nationality');
    await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Clone' }));
    expect(actions.onClone).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }));
  });

  it('opens on the keyboard too, for the row the arrows are standing on', async () => {
    const actions = noActions();
    render(<Harness actions={actions} selected={2} />);
    grid().focus();
    await userEvent.keyboard('{Shift>}{F10}{/Shift}');
    await userEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Run test' }));
    expect(actions.onTest).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }));
    await waitFor(() => expect(grid()).toHaveFocus());
  });
});

describe('ticking rules for a file', () => {
  it('ticks a rule without opening it', async () => {
    const onPicked = vi.fn();
    const onOpen = vi.fn();
    render(<Harness onPicked={onPicked} onOpen={onOpen} />);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Pick Person number required to export' }));
    expect([...(onPicked.mock.calls[0]?.[0] as Set<number>)]).toEqual([1]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('offers no tick on a built-in rule, which has no text to carry', () => {
    const common = [{ ...BASE, id: 3, name: 'Last name present', scope: 'common' as const }];
    render(<Harness rules={common} shown={common} />);
    expect(screen.queryByRole('checkbox', { name: /Last name present/ })).toBeNull();
  });

  it('ticks the row the arrows are standing on with Space', async () => {
    // Four hundred rules would be four hundred tab stops otherwise. The
    // table is the one stop, the arrows walk it, Space ticks where they got.
    const onPicked = vi.fn();
    render(<Harness selected={2} onPicked={onPicked} />);
    grid().focus();
    await userEvent.keyboard(' ');
    expect([...(onPicked.mock.calls[0]?.[0] as Set<number>)]).toEqual([2]);
  });

  it('picks every rule shown from the tick over the column', async () => {
    const onPicked = vi.fn();
    render(<Harness onPicked={onPicked} />);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Pick every rule shown' }));
    expect([...(onPicked.mock.calls[0]?.[0] as Set<number>)]).toEqual([1, 2]);
  });

  it('says what is picked and offers the file, only while something is', async () => {
    const { rerender } = render(<Harness />);
    expect(screen.queryByRole('link', { name: /Export/ })).toBeNull();
    rerender(<Harness picked={new Set([1, 2])} />);
    expect(screen.getByText('2 rules picked')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Export 2 rules' })).toHaveAttribute(
      'href',
      '/api/rules/export?ids=1&ids=2',
    );
  });

  it('offers the file the other way too, for a browser that refuses downloads', async () => {
    const onCopyPicked = vi.fn();
    render(<Harness picked={new Set([1])} onCopyPicked={onCopyPicked} />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(onCopyPicked).toHaveBeenCalled();
  });

  it('clears the lot', async () => {
    const onPicked = vi.fn();
    render(<Harness picked={new Set([1, 2])} onPicked={onPicked} />);
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect([...(onPicked.mock.calls[0]?.[0] as Set<number>)]).toEqual([]);
  });
});

/* Approving and deleting a tickful at once. The bar counts each button's own
 * rules, because no rule is up for all three things the ticks are for. What
 * must never happen is a button that offers more than it will do - the count
 * is the promise. */
describe('the picked bar’s other two buttons', () => {
  const waiting: Rule = { ...BASE, id: 1, name: 'Waiting on review', status: 'configured' };
  const settled: Rule = { ...BASE, id: 2, name: 'Nationality is a known country' };
  const builtIn: Rule = { ...BASE, id: 3, name: 'Required Values', scope: 'common' };
  const library = [waiting, settled, builtIn];

  it('greys each one it cannot do, and says why, rather than hiding it', async () => {
    const onDeletePicked = vi.fn();
    render(
      <Harness rules={library} shown={library} picked={new Set([2, 3])} me={PRIYA} onDeletePicked={onDeletePicked} />,
    );
    const approve = screen.getByRole('button', { name: 'Approve' });
    expect(approve).toBeDisabled();
    expect(approve.parentElement).toHaveAttribute('title', 'Only an administrator can approve rules');

    const remove = screen.getByRole('button', { name: 'Delete' });
    expect(remove).toBeDisabled();
    expect(remove.parentElement).toHaveAttribute('title', 'None of the picked rules is yours to delete');
    await userEvent.click(remove);
    expect(onDeletePicked).not.toHaveBeenCalled();
  });

  it('counts what it would really do, not what is ticked', async () => {
    const onApprovePicked = vi.fn();
    const onDeletePicked = vi.fn();
    render(
      <Harness
        rules={library}
        shown={library}
        picked={new Set([1, 2, 3])}
        me={ADMIN}
        onApprovePicked={onApprovePicked}
        onDeletePicked={onDeletePicked}
      />,
    );
    const approve = screen.getByRole('button', { name: 'Approve 1' });
    expect(approve.parentElement).toHaveAttribute('title', 'Of the 3 picked, 1 is waiting for approval');
    await userEvent.click(approve);
    expect((onApprovePicked.mock.calls[0]?.[0] as Rule[]).map((r) => r.name)).toEqual(['Waiting on review']);

    await userEvent.click(screen.getByRole('button', { name: 'Delete 2' }));
    expect((onDeletePicked.mock.calls[0]?.[0] as Rule[]).map((r) => r.name)).toEqual([
      'Waiting on review',
      'Nationality is a known country',
    ]);
  });
});

/* The page at rest.
 *
 * Three hundred rules handed over on arrival are three hundred rules
 * nobody asked for, and the one somebody wants is not in the first screen
 * of them. So the library opens on the question and fills in once there is
 * one - and what is on screen before anybody types is the thing a wall of
 * rules was actually good for: the lenses, with their counts.
 */
describe('the library before anything is asked of it', () => {
  const resting = (over: Parameters<typeof Harness>[0] = {}) => render(<Harness showAll={false} {...over} />);

  it('shows no rules, and says what to do instead', () => {
    resting();
    expect(screen.queryByRole('grid')).toBeNull();
    expect(screen.queryByText('Person number required')).toBeNull();
    expect(screen.getByText(/The SQL is searched too/)).toBeInTheDocument();
  });

  it('still says what is waiting on somebody, which is what the wall was for', () => {
    const waiting = [BASE, { ...BASE, id: 2, name: 'Waiting', status: 'configured' as const }];
    resting({ rules: waiting, shown: waiting });
    expect(screen.getByRole('tab', { name: /Needs approval 1/ })).toBeInTheDocument();
    // None of them is standing: a lens selected over an empty page would be
    // the page saying it is showing everything while it shows nothing.
    for (const tab of screen.getAllByRole('tab')) expect(tab).toHaveAttribute('aria-selected', 'false');
  });

  it('leaves the count to the lens that selects them, rather than saying it twice', () => {
    resting();
    expect(screen.getByRole('tab', { name: /All 2/ })).toBeInTheDocument();
    expect(screen.queryByText(/in the library/)).toBeNull();
    expect(screen.queryByText('2 rules')).toBeNull();
  });

  it('fills the table the moment a lens is chosen', async () => {
    const onFilters = vi.fn();
    const onShowAll = vi.fn();
    resting({ onFilters, onShowAll });
    await userEvent.click(screen.getByRole('tab', { name: /Drafts/ }));
    expect(onFilters).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft' }));
  });

  it('hands over the whole library when that is what is asked for', async () => {
    // "All" narrows by nothing, so it is the one lens that has to say out
    // loud that it wants all three hundred of them.
    const onShowAll = vi.fn();
    resting({ onShowAll });
    await userEvent.click(screen.getByRole('button', { name: 'Show all 2 rules' }));
    expect(onShowAll).toHaveBeenCalledWith(true);
    await userEvent.click(screen.getByRole('tab', { name: /All 2/ }));
    expect(onShowAll).toHaveBeenLastCalledWith(true);
  });

  it('offers a first rule where the library is empty, not a search', () => {
    resting({ rules: [], shown: [] });
    expect(screen.getByRole('button', { name: '+ New rule' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull();
  });

  it('goes back to resting when the filters are cleared', async () => {
    const onShowAll = vi.fn();
    render(<Harness showAll filters={{ ...NO_FILTERS, search: 'x' }} onShowAll={onShowAll} />);
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onShowAll).toHaveBeenCalledWith(false);
  });

  it('is asked by a search alone, without anything else being pressed', () => {
    render(<Harness showAll={false} filters={{ ...NO_FILTERS, search: 'person' }} />);
    expect(screen.getByRole('grid', { name: 'Rules' })).toBeInTheDocument();
  });

  it('is asked by one of the pickers alone', () => {
    render(<Harness showAll={false} filters={{ ...NO_FILTERS, module: 'Core HR' }} />);
    expect(screen.getByRole('grid', { name: 'Rules' })).toBeInTheDocument();
  });
});
