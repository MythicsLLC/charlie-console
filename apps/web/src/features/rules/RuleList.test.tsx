/* The rule list folded to a rail, and what it takes to read it from there.
 *
 * Folded, the list used to cost a click to open, a click to close, and a
 * 20px square to find twice - on a 44px strip that lit up under the pointer
 * everywhere and was a control almost nowhere. What matters now is that
 * hovering the rail opens the list over the page, that letting go of it
 * closes it again, that choosing a rule out of it closes it, and that a
 * click keeps it open for good.
 */

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ComponentPath, Module, Rule } from '../../api/core';
import { NO_FILTERS } from './library';
import { RuleList } from './RuleList';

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

function list(onSelect = vi.fn()) {
  render(
    <RuleList
      rules={RULES}
      shown={RULES}
      entries={ENTRIES}
      selected={null}
      onSelect={onSelect}
      filters={NO_FILTERS}
      onFilters={() => {}}
      filtersOpen={false}
      onFiltersOpen={() => {}}
      onNew={() => {}}
    />,
  );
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
});
