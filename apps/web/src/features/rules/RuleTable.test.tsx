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
import { NEWEST_FIRST, NO_FILTERS, PAGE_SIZE, type RuleFilters, type RuleOrder } from './library';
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
  onEdit: vi.fn(),
  onDelete: vi.fn(),
});

function Harness({
  onSelect = () => {},
  onOpen = () => {},
  rules = RULES,
  shown = RULES,
  filters = NO_FILTERS,
  answered = filters,
  onFilters = () => {},
  order = NEWEST_FIRST,
  onOrder = () => {},
  // The table itself is what most of these are about, so they start past
  // the question the page opens on. The tests for that are at the end.
  searched = true,
  onSearch = () => {},
  onReset = () => {},
  page = 1,
  onPage = () => {},
  pageSize = PAGE_SIZE,
  onPageSize = () => {},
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
  answered?: RuleFilters;
  onFilters?: (next: RuleFilters) => void;
  order?: RuleOrder;
  onOrder?: (next: RuleOrder) => void;
  searched?: boolean;
  onSearch?: (next: RuleFilters) => void;
  onReset?: () => void;
  page?: number;
  onPage?: (next: number) => void;
  pageSize?: number;
  onPageSize?: (next: number) => void;
  me?: Me;
  actions?: RuleRowActions;
  selected?: number | null;
  picked?: ReadonlySet<number>;
  onPicked?: (next: Set<number>) => void;
  onCopyPicked?: (ids: number[]) => void;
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
      answered={answered}
      onFilters={onFilters}
      onSearch={onSearch}
      onReset={onReset}
      searched={searched}
      page={page}
      onPage={onPage}
      pageSize={pageSize}
      onPageSize={onPageSize}
      order={order}
      onOrder={onOrder}
      onNew={() => {}}
      picked={picked}
      onPicked={onPicked}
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

  it('asks the question in one press, setting only the two fields it owns', async () => {
    // The lens is where a rule is in its life; the search is what it is
    // about. Choosing one must not throw the other away - and it runs the
    // search rather than filling in a picker somebody then has to run.
    const onSearch = vi.fn();
    render(<Harness filters={{ ...NO_FILTERS, search: 'person' }} onSearch={onSearch} />);
    await userEvent.click(screen.getByRole('tab', { name: /Drafts/ }));
    expect(onSearch).toHaveBeenCalledWith({ ...NO_FILTERS, search: 'person', status: 'draft', tested: '' });
  });
});

describe('narrowing it by what a rule is about', () => {
  it('offers only what something is filed under', () => {
    render(<Harness />);
    const where = screen.getByLabelText('Component');
    expect(within(where).getByRole('option', { name: 'PersonName' })).toBeInTheDocument();
    expect(within(where).queryByRole('option', { name: 'Assignment' })).toBeNull();
  });

  it('carries the three pickers that matter and nothing else', () => {
    // It had two more - the validation type and who wrote the rule - and
    // neither is a question anybody arrives with. Both are still columns in
    // the table and still read by the search box.
    render(<Harness />);
    expect(screen.queryByLabelText('Validation type')).toBeNull();
    expect(screen.queryByLabelText('Written by')).toBeNull();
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

  it('puts the page back on the question when the finder is cleared', async () => {
    // Clear is the way out of the table, not only out of the fields: empty
    // pickers over four hundred rules would be the page claiming nothing was
    // asked while it answered everything.
    const onReset = vi.fn();
    render(
      <Harness filters={{ ...NO_FILTERS, status: 'draft', search: 'x', reach: 'PersonName' }} onReset={onReset} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(onReset).toHaveBeenCalled();
  });

  it('asks the question from the button, and from Enter in the box', async () => {
    // The library is a form: filling in "Module: Core HR" is half a
    // question, and a table relaid between the halves is a table nobody
    // asked for yet.
    const onSearch = vi.fn();
    const filters = { ...NO_FILTERS, module: 'Core HR' };
    render(<Harness filters={filters} onSearch={onSearch} />);
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(onSearch).toHaveBeenCalledWith(filters);

    onSearch.mockClear();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search rules' }), '{Enter}');
    expect(onSearch).toHaveBeenCalledWith(filters);
  });

  it('offers the way out of a search that found nothing, not a new rule', async () => {
    const onReset = vi.fn();
    render(<Harness shown={[]} filters={{ ...NO_FILTERS, search: 'zzz' }} onReset={onReset} />);
    expect(screen.getByText('No rule matches that.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ New rule' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    expect(onReset).toHaveBeenCalled();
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
    expect(items()).toEqual(['View SQL', 'Run test', 'Clone', 'Export to Excel', 'Export JSON', 'Edit', 'Delete']);
  });

  it('drops Edit and Delete for somebody who may not change the rule', async () => {
    await open('Nationality', { ...PRIYA, id: 99 });
    expect(items()).toEqual(['View SQL', 'Run test', 'Clone', 'Export to Excel', 'Export JSON']);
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

  it('says what is picked, and says nothing while nothing is', () => {
    const { rerender } = render(<Harness />);
    expect(screen.queryByText(/rules picked/)).toBeNull();
    rerender(<Harness picked={new Set([1, 2])} />);
    expect(screen.getByText('2 rules picked')).toBeInTheDocument();
  });

  it('takes the bundle straight from the bar, asking nothing', () => {
    render(<Harness picked={new Set([1, 2])} />);
    // A link the browser follows, not a button that opens a question about
    // which file. A managed browser also weighs a pressed link differently
    // from a made one, which is why it is not a button that fetches.
    const bundle = screen.getByRole('link', { name: /JSON/ });
    expect(bundle).toHaveAttribute('href', expect.stringContaining('/api/rules/export?ids=1&ids=2'));
    expect(bundle.getAttribute('download')).toMatch(/^charlie-rules-2-\d{4}-\d{2}-\d{2}\.json$/);
    // The spreadsheet is not one of the bar's: it is over the table.
    expect(document.querySelector('.rule-picked a[href*="export.xlsx"]')).toBeNull();
  });

  it('takes the spreadsheet from over the table, where the filters are', () => {
    // Nothing ticked and nothing narrowed: the whole library, asked for
    // without naming four hundred rules in a URL.
    render(<Harness />);
    const sheet = screen.getByRole('link', { name: /Export to Excel/ });
    expect(sheet).toHaveAttribute('href', '/api/rules/export.xlsx');
    expect(sheet.getAttribute('download')).toMatch(/^charlie-rules-2-\d{4}-\d{2}-\d{2}\.xlsx$/);
    // On the filters' own line, not down in the bar of ticked rules.
    expect(sheet.closest('.rule-finder')).not.toBeNull();
  });

  it('carries what the question left on screen', () => {
    // A narrowed table is somebody saying which rules they mean, so the
    // sheet is of those and the count says so.
    render(<Harness shown={[RULES[1]!]} />);
    const sheet = screen.getByRole('link', { name: /Export to Excel/ });
    expect(sheet).toHaveAttribute('href', '/api/rules/export.xlsx?ids=2');
    expect(sheet.getAttribute('download')).toMatch(/^charlie-rules-1-/);
  });

  it('carries the ticked rules instead, and says how many', () => {
    render(<Harness picked={new Set([2])} />);
    const sheet = screen.getByRole('link', { name: /Export 1 to Excel/ });
    expect(sheet).toHaveAttribute('href', '/api/rules/export.xlsx?ids=2');
    expect(sheet.getAttribute('download')).toMatch(/^charlie-rules-1-/);
  });

  it('offers no spreadsheet of nothing', () => {
    // At rest there is no table to be a spreadsheet of, and a question that
    // found nothing has nothing to write.
    const { unmount } = render(<Harness searched={false} shown={[]} />);
    expect(screen.queryByRole('link', { name: /Excel/ })).toBeNull();
    unmount();
    render(<Harness shown={[]} />);
    expect(screen.queryByRole('link', { name: /Excel/ })).toBeNull();
  });

  it('offers the clipboard for a browser that will not take a download', async () => {
    const onCopyPicked = vi.fn();
    render(<Harness picked={new Set([1, 2])} onCopyPicked={onCopyPicked} />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy JSON' }));
    expect(onCopyPicked).toHaveBeenCalledWith([1, 2]);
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
  const resting = (over: Parameters<typeof Harness>[0] = {}) =>
    render(<Harness searched={false} shown={[]} {...over} />);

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
    const onSearch = vi.fn();
    resting({ onSearch });
    await userEvent.click(screen.getByRole('tab', { name: /Drafts/ }));
    expect(onSearch).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft' }));
  });

  it('hands over the whole library when that is what is asked for', async () => {
    // Pressing Search with nothing narrowed is a question too: "all of
    // them". It is said out loud here rather than being what an empty form
    // happens to mean.
    const onSearch = vi.fn();
    resting({ onSearch });
    await userEvent.click(screen.getByRole('button', { name: 'Show all 2 rules' }));
    expect(onSearch).toHaveBeenCalledWith(NO_FILTERS);
  });

  it('offers a first rule where the library is empty, not a search', () => {
    resting({ rules: [], shown: [] });
    expect(screen.getByRole('button', { name: '+ New rule' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull();
  });

  it('goes back to resting when the filters are cleared', async () => {
    const onReset = vi.fn();
    render(<Harness searched filters={{ ...NO_FILTERS, search: 'x' }} onReset={onReset} />);
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(onReset).toHaveBeenCalled();
  });

  it('offers the way out of a search that narrowed nothing, which no field would clear', async () => {
    const onReset = vi.fn();
    render(<Harness searched filters={NO_FILTERS} onReset={onReset} />);
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(onReset).toHaveBeenCalled();
  });

  it('stays on the question while the fields are being filled in', () => {
    // Half a question is not a question: "Module: Core HR" with the business
    // object still to come used to lay out every rule in Core HR, and lay
    // them out again when the next picker moved.
    render(<Harness searched={false} filters={{ ...NO_FILTERS, module: 'Core HR', search: 'person' }} />);
    expect(screen.queryByRole('grid', { name: 'Rules' })).toBeNull();
  });
});

/* One page at a time.
 *
 * Five hundred rows in one scroll is a scrollbar with no landmarks in it:
 * the row somebody wants is on none of the screens they have looked at, and
 * they cannot say where they are. Fifty is a screen and a bit, and the count
 * beside the pager is the thing a wall of rows never said.
 */
describe('paging a long answer', () => {
  const many = Array.from({ length: 120 }, (_, i) => ({
    ...BASE,
    id: i + 1,
    name: `Rule ${String(i + 1).padStart(3, '0')}`,
  }));
  const names = () => Array.from(document.querySelectorAll('.rule-row-name')).map((el) => el.textContent);

  it('shows one page of the answer and says which part of it that is', () => {
    render(<Harness rules={many} shown={many} />);
    expect(names()).toHaveLength(50);
    expect(names()[0]).toBe('Rule 001');
    expect(screen.getByText('1–50 of 120 rules')).toBeInTheDocument();
    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();
  });

  it('walks to the next page and back', async () => {
    const onPage = vi.fn();
    const { rerender } = render(<Harness rules={many} shown={many} onPage={onPage} />);
    expect(screen.getByRole('button', { name: '← Previous' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Next →' }));
    expect(onPage).toHaveBeenCalledWith(2);

    rerender(<Harness rules={many} shown={many} page={2} onPage={onPage} />);
    expect(names()[0]).toBe('Rule 051');
    expect(screen.getByText('51–100 of 120 rules')).toBeInTheDocument();
    expect(screen.getByText('Page 2 of 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next →' })).toBeEnabled();

    rerender(<Harness rules={many} shown={many} page={3} onPage={onPage} />);
    expect(names()).toHaveLength(20);
    expect(screen.getByRole('button', { name: 'Next →' })).toBeDisabled();
  });

  it('lands on rules rather than on nothing when the page is past the end', () => {
    // Narrowing a search under somebody standing on page 7.
    render(<Harness rules={many} shown={many.slice(0, 12)} page={7} />);
    expect(names()).toHaveLength(12);
  });

  it('offers no pager where there is nothing to page through', () => {
    render(<Harness />);
    expect(screen.queryByRole('navigation', { name: 'Pages of rules' })).toBeNull();
  });

  it('holds as many rows as were asked for', () => {
    render(<Harness rules={many} shown={many} pageSize={25} page={2} />);
    expect(names()).toHaveLength(25);
    expect(names()[0]).toBe('Rule 026');
    expect(screen.getByText('26–50 of 120 rules')).toBeInTheDocument();
    expect(screen.getByText('Page 2 of 5')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '25' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '50' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('stays with the rules being read when the size changes', async () => {
    const onPage = vi.fn();
    const onPageSize = vi.fn();
    render(<Harness rules={many} shown={many} page={3} onPage={onPage} onPageSize={onPageSize} />);
    // Row 101 heads page 3 of fifties, and is on page 5 of twenty-fives.
    await userEvent.click(screen.getByRole('button', { name: '25' }));
    expect(onPageSize).toHaveBeenCalledWith(25);
    expect(onPage).toHaveBeenCalledWith(5);
  });

  it('keeps the way back to a smaller page when everything fits on one', () => {
    render(<Harness rules={many} shown={many} pageSize={200} />);
    expect(names()).toHaveLength(120);
    expect(screen.queryByRole('navigation', { name: 'Pages of rules' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Rows per page' })).toBeInTheDocument();
  });

  it('asks for no size where every size looks the same', () => {
    render(<Harness rules={many} shown={many.slice(0, 25)} />);
    expect(screen.queryByRole('group', { name: 'Rows per page' })).toBeNull();
  });

  it('ticks the page in front of somebody, not the five hundred behind it', async () => {
    const onPicked = vi.fn();
    render(<Harness rules={many} shown={many} onPicked={onPicked} />);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Pick every rule shown' }));
    expect((onPicked.mock.calls[0]?.[0] as Set<number>).size).toBe(50);
  });
});
