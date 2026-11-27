/* The rule list folded to a rail, and what it takes to read it from there.
 *
 * Folded, the list used to cost a click to open, a click to close, and a
 * 20px square to find twice - on a 44px strip that lit up under the pointer
 * everywhere and was a control almost nowhere. What matters now is that
 * hovering the rail opens the list over the page, that letting go of it
 * closes it again, that choosing a rule out of it closes it, and that a
 * click keeps it open for good.
 */

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Me } from '../../api/auth';
import type { ComponentPath, Module, Rule } from '../../api/core';
import { NO_FILTERS, type RuleFilters } from './library';
import { useRulePane } from './pane';
import { RuleList, type RuleRowActions } from './RuleList';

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

const RAIL = /Show the rules/;

/** Its author, who may edit and delete it while it is a draft. */
const PRIYA: Me = { id: 7, username: 'priya', displayName: 'Priya', role: 'analyst', theme: null, csrfToken: '' };

const noActions = (): RuleRowActions => ({
  onViewSql: vi.fn(),
  onTest: vi.fn(),
  onClone: vi.fn(),
  onExport: vi.fn(),
  onCopyFile: vi.fn(),
  onEdit: vi.fn(),
  onDelete: vi.fn(),
});

/** The list with its pane, which the page owns. */
function Harness({
  onSelect,
  split,
  rules = RULES,
  shown = RULES,
  filters = NO_FILTERS,
  onFilters = () => {},
  me = PRIYA,
  actions = noActions(),
  selected = null,
  picked = new Set<number>(),
  onPicked = () => {},
  onCopyPicked = () => {},
  onApprovePicked = () => {},
  onDeletePicked = () => {},
}: {
  onSelect: (id: number) => void;
  split?: boolean;
  rules?: Rule[];
  shown?: Rule[];
  filters?: RuleFilters;
  onFilters?: (next: RuleFilters) => void;
  me?: Me;
  actions?: RuleRowActions;
  selected?: number | null;
  picked?: ReadonlySet<number>;
  onPicked?: (next: Set<number>) => void;
  onCopyPicked?: () => void;
  onApprovePicked?: (rules: Rule[]) => void;
  onDeletePicked?: (rules: Rule[]) => void;
}) {
  const pane = useRulePane();
  return (
    <RuleList
      pane={pane}
      split={split}
      rules={rules}
      shown={shown}
      entries={ENTRIES}
      selected={selected}
      onSelect={onSelect}
      filters={filters}
      onFilters={onFilters}
      filtersOpen={false}
      onFiltersOpen={() => {}}
      onNew={() => {}}
      picked={picked}
      onPicked={onPicked}
      onApprovePicked={onApprovePicked}
      onDeletePicked={onDeletePicked}
      exportHref={`/api/rules/export?${[...picked].map((id) => `ids=${id}`).join('&')}`}
      onCopyPicked={onCopyPicked}
      me={me}
      actions={actions}
    />
  );
}

function list(onSelect = vi.fn(), split?: boolean) {
  render(<Harness onSelect={onSelect} split={split} />);
  return { onSelect };
}

/** Folded, as the browser remembers it between visits. */
function folded() {
  localStorage.setItem('charlie-rules-collapsed', '1');
}

const shown = () => screen.queryByRole('listbox', { name: 'Rules' });

beforeEach(() => {
  localStorage.clear();
});

describe('the rule list folded to a rail', () => {
  it('is a rail with the count on it, and no list', () => {
    folded();
    list();
    expect(screen.getByRole('button', { name: RAIL })).toBeInTheDocument();
    expect(shown()).not.toBeInTheDocument();
  });

  it('opens the list on hover and closes it again on the way out', async () => {
    folded();
    list();
    const rail = screen.getByRole('button', { name: RAIL });
    await userEvent.hover(rail);
    expect(shown()).toBeInTheDocument();
    // Out of the rail and everything it is holding open.
    await userEvent.unhover(rail.parentElement!);
    await waitFor(() => expect(shown()).not.toBeInTheDocument());
  });

  it('opens it for a keyboard too, and closes it when the focus leaves', async () => {
    folded();
    list();
    render(<button type="button">somewhere else</button>);
    await userEvent.tab();
    expect(screen.getByRole('button', { name: RAIL })).toHaveFocus();
    expect(shown()).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'somewhere else' }));
    await waitFor(() => expect(shown()).not.toBeInTheDocument());
  });

  it('closes behind the rule it was opened to find', async () => {
    folded();
    const { onSelect } = list();
    await userEvent.hover(screen.getByRole('button', { name: RAIL }));
    await userEvent.click(screen.getByText('Nationality is a known country'));
    expect(onSelect).toHaveBeenCalledWith(2);
    await waitFor(() => expect(shown()).not.toBeInTheDocument());
  });

  it('is kept open by a click on the rail, and the rail goes with it', async () => {
    folded();
    list();
    await userEvent.click(screen.getByRole('button', { name: RAIL }));
    expect(shown()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: RAIL })).not.toBeInTheDocument();
    // And it stays: the fold is remembered in this browser.
    expect(localStorage.getItem('charlie-rules-collapsed')).toBe('0');
  });

  it('offers to keep a peek, where open offers to fold', async () => {
    folded();
    list();
    await userEvent.hover(screen.getByRole('button', { name: RAIL }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep the rules open' }));
    expect(screen.getByRole('button', { name: 'Hide the rules' })).toBeInTheDocument();
    expect(shown()).toBeInTheDocument();
  });

  it('has no edge to drag while it is only a peek', async () => {
    folded();
    list();
    const handle = () => screen.queryByRole('separator', { name: 'Resize the rule list' });
    await userEvent.hover(screen.getByRole('button', { name: RAIL }));
    // A peek sits over the page, so there is no shared edge to pull.
    expect(handle()).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Keep the rules open' }));
    expect(handle()).toBeInTheDocument();
  });

  it('is the list itself when it was never folded', () => {
    list();
    expect(shown()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: RAIL })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide the rules' })).toBeInTheDocument();
  });

  it('keeps a peek open while the keyboard is in it', async () => {
    folded();
    list();
    const rail = screen.getByRole('button', { name: RAIL });
    await userEvent.hover(rail);
    await userEvent.click(screen.getByRole('searchbox', { name: 'Search rules' }));
    // The hand leaves the mouse to type; the search box must not go with it.
    await userEvent.unhover(rail.parentElement!);
    expect(shown()).toBeInTheDocument();
  });

  it('closes a peek on Escape, and hands the rail back the focus', async () => {
    folded();
    list();
    await userEvent.hover(screen.getByRole('button', { name: RAIL }));
    await userEvent.click(screen.getByRole('searchbox', { name: 'Search rules' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(shown()).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: RAIL })).toHaveFocus();
  });

  it('ignores the fold where the list is the whole page', () => {
    // Remembered from a wide screen, where there was a rule beside it. Here
    // folding it would leave a 44px rail and nothing else.
    folded();
    list(vi.fn(), false);
    expect(shown()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: RAIL })).not.toBeInTheDocument();
    // Neither folding nor dragging is offered: both are about sharing a row
    // with something, and here there is nothing to share it with.
    expect(screen.queryByRole('button', { name: 'Hide the rules' })).not.toBeInTheDocument();
    expect(screen.queryByRole('separator', { name: 'Resize the rule list' })).not.toBeInTheDocument();
  });
});

describe('when nothing matches', () => {
  it('offers the way out of the search rather than a new rule', async () => {
    const onFilters = vi.fn();
    render(
      <Harness
        onSelect={vi.fn()}
        shown={[]}
        filters={{ ...NO_FILTERS, search: 'nothing like it' }}
        onFilters={onFilters}
      />,
    );
    expect(screen.getByText('No rule matches that.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ New rule' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    expect(onFilters).toHaveBeenCalledWith(NO_FILTERS);
  });

  it('offers a first rule where there are none at all', () => {
    render(<Harness onSelect={vi.fn()} rules={[]} shown={[]} />);
    expect(screen.getByText('No rules yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+ New rule' })).toBeInTheDocument();
  });
});

/* The row's right-click menu: the same five things the rule's own panel
 * offers in its footer, on the row, so acting on a rule does not mean
 * selecting it, reading it and finding the button. What it offers depends on
 * the rule under the pointer - not on the selected one, and not on what the
 * account may do to some other rule. */
describe('what a row offers on a right-click', () => {
  const menu = () => screen.getByRole('menu');
  /** What the menu offers, as it is read out: the gutter glyph is
   *  decorative and hidden from the accessibility tree, so it is not part of
   *  what any of these items says. */
  const items = () =>
    within(menu())
      .getAllByRole('menuitem')
      .map((item) => item.textContent?.replace(item.querySelector('[aria-hidden]')?.textContent ?? '', '').trim());

  async function rightClick(name: RegExp | string, over: Partial<Parameters<typeof Harness>[0]> = {}) {
    const actions = noActions();
    render(<Harness onSelect={vi.fn()} actions={actions} {...over} />);
    await userEvent.pointer({ keys: '[MouseRight]', target: screen.getByRole('option', { name }) });
    return actions;
  }

  /** Priya's own, still a draft: hers to change until somebody approves it. */
  const DRAFT: Rule = { ...BASE, id: 4, name: 'Hire date is not in the future', status: 'draft' };

  it('offers all seven on a rule its author may still change', async () => {
    await rightClick(/Hire date/, { rules: [DRAFT], shown: [DRAFT] });
    expect(items()).toEqual(['View SQL', 'Run test', 'Clone', 'Export', 'Copy as JSON', 'Edit', 'Delete']);
  });

  it('offers all seven to an administrator, on a rule that is already approved', async () => {
    // `BASE` is approved, so not even its author may change it any more.
    const admin: Me = { ...PRIYA, id: 1, username: 'admin', displayName: 'admin', role: 'admin' };
    await rightClick(/Person number required/, { me: admin });
    expect(items()).toEqual(['View SQL', 'Run test', 'Clone', 'Export', 'Copy as JSON', 'Edit', 'Delete']);
  });

  it('acts on the rule it was opened on, and hands it over whole', async () => {
    const actions = await rightClick(/Nationality is a known country/);
    await userEvent.click(within(menu()).getByRole('menuitem', { name: 'Clone' }));
    expect(actions.onClone).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }));
    // And not on the one that happens to be selected.
    expect(actions.onClone).not.toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
  });

  it('drops Edit and Delete for somebody who may not change the rule', async () => {
    // Not its author, and not an administrator: reading it, testing it and
    // taking a copy are still theirs to do.
    const stranger: Me = { ...PRIYA, id: 8, username: 'sam', displayName: 'Sam' };
    await rightClick(/Hire date/, { me: stranger, rules: [DRAFT], shown: [DRAFT] });
    expect(items()).toEqual(['View SQL', 'Run test', 'Clone', 'Export', 'Copy as JSON']);
  });

  it('drops Clone and both ways out on a built-in rule, which has no text of its own', async () => {
    const built: Rule = { ...BASE, id: 3, name: 'Last name present', scope: 'common', componentId: null, sql: '' };
    await rightClick(/Last name present/, { rules: [built], shown: [built] });
    expect(items()).toEqual(['View SQL', 'Run test']);
  });

  it('opens on the keyboard too, for the selected rule', async () => {
    // The rows are not focusable - the list is - so there is nothing for the
    // browser to aim its own menu at, and the Menu key has to say where.
    const actions = noActions();
    render(<Harness onSelect={vi.fn()} actions={actions} selected={2} />);
    const rules = screen.getByRole('listbox', { name: 'Rules' });
    rules.focus();
    await userEvent.keyboard('{ContextMenu}');
    await userEvent.click(within(menu()).getByRole('menuitem', { name: 'Run test' }));
    expect(actions.onTest).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }));
    // And the list has the keys back, so the arrows still walk it.
    await waitFor(() => expect(rules).toHaveFocus());
  });
});

/* Ticking rules for a file.
 *
 * The list already had a selection - the rule the panel shows - and a tick
 * is a second, different thing: "this one goes in the file". The two must
 * not be each other, because picking twelve rules would otherwise be twelve
 * trips through somebody else's SQL.
 */
describe('picking rules to export', () => {
  function picking(picked: number[] = []) {
    const onPicked = vi.fn();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} picked={new Set(picked)} onPicked={onPicked} />);
    return { onPicked, onSelect };
  }

  it('ticks a rule without opening it', async () => {
    const { onPicked, onSelect } = picking();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Pick Person number required to export' }));
    expect([...(onPicked.mock.calls[0]?.[0] as Set<number>)]).toEqual([1]);
    // The panel beside the list is still showing whatever it was showing.
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('offers no tick on a built-in rule, which has no text to carry', () => {
    const built: Rule = { ...BASE, id: 3, name: 'Last name present', scope: 'common', componentId: null, sql: '' };
    render(<Harness onSelect={vi.fn()} rules={[built]} shown={[built]} />);
    expect(screen.queryByRole('checkbox', { name: /Last name present/ })).toBeNull();
  });

  it('says what is picked and offers the file, only while something is', async () => {
    render(<Harness onSelect={vi.fn()} />);
    expect(screen.queryByRole('link', { name: /Export/ })).toBeNull();

    render(<Harness onSelect={vi.fn()} picked={new Set([1, 2])} />);
    expect(screen.getByText('2 rules picked')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Export 2 rules' });
    // A link, so the browser downloads it with the session cookie.
    expect(link).toHaveAttribute('href', '/api/rules/export?ids=1&ids=2');
  });

  it('offers the file the other way too, for a browser that refuses downloads', async () => {
    // A managed browser can refuse the download outright, and a library
    // nobody can get out of the console is the thing exporting exists to
    // prevent. The same file goes on the clipboard instead.
    const onCopyPicked = vi.fn();
    render(<Harness onSelect={vi.fn()} picked={new Set([1, 2])} onCopyPicked={onCopyPicked} />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(onCopyPicked).toHaveBeenCalled();
  });

  it('picks every rule shown from the tick above the list', async () => {
    const onPicked = vi.fn();
    render(<Harness onSelect={vi.fn()} picked={new Set()} onPicked={onPicked} />);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Pick every rule shown' }));
    expect([...(onPicked.mock.calls[0]?.[0] as Set<number>)]).toEqual([1, 2]);
  });

  it('ticks the selected rule with Space, since the ticks are not in the tab order', async () => {
    // Four hundred rules would be four hundred tab stops otherwise. The list
    // is the one stop, the arrows walk it, and Space ticks where they got to.
    const onPicked = vi.fn();
    render(<Harness onSelect={vi.fn()} selected={2} onPicked={onPicked} />);
    screen.getByRole('listbox', { name: 'Rules' }).focus();
    await userEvent.keyboard(' ');
    expect([...(onPicked.mock.calls[0]?.[0] as Set<number>)]).toEqual([2]);
  });

  it('clears the lot', async () => {
    const onPicked = vi.fn();
    render(<Harness onSelect={vi.fn()} picked={new Set([1, 2])} onPicked={onPicked} />);
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect([...(onPicked.mock.calls[0]?.[0] as Set<number>)]).toEqual([]);
  });
});

/* Approving and deleting a tickful at once.
 *
 * The bar counts each button's own rules, because no rule is up for all
 * three things the ticks are for. What must never happen is a button that
 * offers more than it will do - the count is the promise. */
describe('the picked bar’s other two buttons', () => {
  const ADMIN: Me = { id: 1, username: 'admin', displayName: 'admin', role: 'admin', theme: null, csrfToken: '' };
  // One waiting for approval, one approved, and a built-in that is neither
  // this account's nor anybody's to delete.
  const waiting: Rule = { ...BASE, id: 1, name: 'Waiting on review', status: 'configured' };
  const settled: Rule = { ...BASE, id: 2, name: 'Nationality is a known country' };
  const builtIn: Rule = { ...BASE, id: 3, name: 'Required Values', scope: 'common' };
  const library = [waiting, settled, builtIn];

  it('greys each one it cannot do, and says why, rather than hiding it', async () => {
    // Priya may delete neither of these: one is approved and the other is
    // built in. And an analyst approves nothing at all. A button that was
    // simply absent would read as a console that cannot do this.
    const onDeletePicked = vi.fn();
    render(
      <Harness
        onSelect={vi.fn()}
        rules={library}
        shown={library}
        picked={new Set([2, 3])}
        me={PRIYA}
        onDeletePicked={onDeletePicked}
      />,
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
        onSelect={vi.fn()}
        rules={library}
        shown={library}
        picked={new Set([1, 2, 3])}
        me={ADMIN}
        onApprovePicked={onApprovePicked}
        onDeletePicked={onDeletePicked}
      />,
    );
    // Three ticked; one of them is waiting for approval, and two of them
    // are an administrator's to delete - the built-in is nobody's.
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
