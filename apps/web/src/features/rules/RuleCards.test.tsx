/* The library filed under the catalog, rather than listed.
 *
 * The card view exists for the arrival the table cannot serve: not "which
 * rule was it called" but "what do we check on Worker". So what is tested
 * here is that the headings are the catalog, that a heading folds away and
 * stays folded while a different search goes past, and that a card is a row
 * by another name - same tick, same menu, same split between walking the
 * page and opening a rule off it.
 */

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { ComponentPath, Module, Rule } from '../../api/core';
import { groupRules } from './grouping';
import { RuleCards } from './RuleCards';

const BASE: Rule = {
  id: 1,
  name: 'Person number is present',
  description: 'Every staged worker must carry a person number',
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
const rule = (over: Partial<Rule>): Rule => ({ ...BASE, ...over });

const CORE: Module = {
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
        {
          id: 11,
          name: 'Address',
          mandatory: false,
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
const bo = CORE.businessObjects[0]!;
const ENTRIES: ComponentPath[] = bo.components.map((component) => ({ module: CORE, businessObject: bo, component }));

const SHOWN: Rule[] = [
  rule({ id: 1, name: 'On PersonName', componentId: 10 }),
  rule({ id: 2, name: 'Also on PersonName', componentId: 10 }),
  rule({ id: 3, name: 'On Address', componentId: 11 }),
];

function Harness({
  shown = SHOWN,
  selected = null,
  onSelect = () => {},
  onOpen = () => {},
  picked = new Set<number>(),
  onPick = () => {},
  menuFor = () => [{ label: 'View SQL', onSelect: () => {} }],
}: {
  shown?: Rule[];
  selected?: number | null;
  onSelect?: (id: number) => void;
  onOpen?: (id: number) => void;
  picked?: ReadonlySet<number>;
  onPick?: (id: number) => void;
  menuFor?: Parameters<typeof RuleCards>[0]['menuFor'];
}) {
  return (
    <RuleCards
      groups={groupRules(shown, ENTRIES)}
      shown={shown}
      selected={selected}
      onSelect={onSelect}
      onOpen={onOpen}
      picked={picked}
      anyPicked={picked.size > 0}
      onPick={onPick}
      menuFor={menuFor}
    />
  );
}

const cards = () => screen.getByRole('grid', { name: 'Rules by where they are written' });

describe('the rules under the catalog', () => {
  it('puts a heading over each part of the catalog, with how many are filed there', () => {
    render(<Harness />);
    expect(screen.getByRole('button', { name: /Core HR › Worker › PersonName 2/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Core HR › Worker › Address 1/ })).toBeInTheDocument();
  });

  it('folds a heading away and says which it is', async () => {
    render(<Harness />);
    const head = screen.getByRole('button', { name: /PersonName/ });
    expect(head).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(head);
    expect(head).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('On PersonName')).toBeNull();
    // The rules filed elsewhere are untouched.
    expect(screen.getByText('On Address')).toBeInTheDocument();
  });

  it('opens a heading that arrives from a new search', () => {
    // Folded is what is remembered, not open: a heading somebody has never
    // seen before should not come up already shut.
    const { rerender } = render(<Harness shown={[SHOWN[0]!]} />);
    rerender(<Harness shown={SHOWN} />);
    expect(screen.getByRole('button', { name: /Address/ })).toHaveAttribute('aria-expanded', 'true');
  });
});

describe('a card, which is a row by another name', () => {
  it('opens the rule it is clicked on', async () => {
    const onOpen = vi.fn();
    render(<Harness onOpen={onOpen} />);
    await userEvent.click(screen.getByText('On Address'));
    expect(onOpen).toHaveBeenCalledWith(3);
  });

  it('ticks a rule without opening it', async () => {
    const onPick = vi.fn();
    const onOpen = vi.fn();
    render(<Harness onPick={onPick} onOpen={onOpen} />);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Pick On Address to export' }));
    expect(onPick).toHaveBeenCalledWith(3);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('offers no tick on a built-in rule, which has no text to carry', () => {
    render(<Harness shown={[rule({ id: 9, name: 'Required Values', scope: 'common', componentId: null })]} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('carries the same right-click menu the table rows do', async () => {
    const run = vi.fn();
    render(<Harness menuFor={(r) => [{ label: `View SQL for ${r.name}`, onSelect: run }]} />);
    await userEvent.pointer({ keys: '[MouseRight]', target: screen.getByText('On Address') });
    await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'View SQL for On Address' }));
    expect(run).toHaveBeenCalled();
  });
});

describe('walking the cards', () => {
  it('is one tab stop, and says which card it is standing on', () => {
    render(<Harness selected={2} />);
    expect(cards()).toHaveAttribute('tabindex', '0');
    expect(cards()).toHaveAttribute('aria-activedescendant', 'rule-card-2');
  });

  it('walks across the page as it reads, out of one heading and into the next', async () => {
    // The flat order is the order the headings lay the cards out in, so the
    // right arrow leaves PersonName's two and arrives at Address's one.
    const onSelect = vi.fn();
    render(<Harness selected={2} onSelect={onSelect} />);
    cards().focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(onSelect).toHaveBeenCalledWith(3);
  });

  it('highlights without opening, and opens on Enter', async () => {
    const onSelect = vi.fn();
    const onOpen = vi.fn();
    render(<Harness selected={1} onSelect={onSelect} onOpen={onOpen} />);
    cards().focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(onSelect).toHaveBeenCalledWith(2);
    expect(onOpen).not.toHaveBeenCalled();
    await userEvent.keyboard('{Enter}');
    expect(onOpen).toHaveBeenCalledWith(1);
  });

  it('ticks the card it is standing on with Space', async () => {
    const onPick = vi.fn();
    render(<Harness selected={3} onPick={onPick} />);
    cards().focus();
    await userEvent.keyboard(' ');
    expect(onPick).toHaveBeenCalledWith(3);
  });

  it('jumps to the ends with Home and End', async () => {
    const onSelect = vi.fn();
    render(<Harness selected={2} onSelect={onSelect} />);
    cards().focus();
    await userEvent.keyboard('{End}');
    expect(onSelect).toHaveBeenLastCalledWith(3);
    await userEvent.keyboard('{Home}');
    expect(onSelect).toHaveBeenLastCalledWith(1);
  });
});
