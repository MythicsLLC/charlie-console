/* Dragging the HDL structure pane wider.
 *
 * Oracle's own names are long and the tree is deep, so the pane is draggable
 * and remembers where it was left. What matters here is that the width lands
 * on the element as a custom property (the stacked layout under 1100px has to
 * be able to override it), that it cannot be dragged to a width nothing fits
 * in, that the grip on that edge drags it rather than swallowing the press,
 * and that the keyboard reaches it too - a separator nobody can move without
 * a mouse is not finished. */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TreePane } from './TreePane';
import type { Component, Pod, Workspace } from '../../api/core';
import type { TreeModule } from './model';

const component = (id: number, name: string, mandatory = false): Component => ({
  id,
  name,
  mandatory,
  parentId: null,
  workspaceCount: 1,
  ruleCount: 0,
  attributeCount: 4,
  template: null,
});

const WORKER = component(10, 'Worker', true);
const PERSON_NAME = component(11, 'PersonName', true);

const TREE: TreeModule[] = [
  {
    module: { id: 1, name: 'Core HR', businessObjects: [] },
    bos: [{ bo: { id: 5, name: 'Worker', components: [WORKER, PERSON_NAME] }, components: [WORKER, PERSON_NAME] }],
  },
];

const WORKSPACE = {
  id: 1,
  name: 'Acme go-live',
  podId: 3,
  componentIds: [WORKER.id, PERSON_NAME.id],
  memberIds: [],
  ruleCount: 0,
  rulesByComponent: {},
  dateFormat: '',
  createdAt: new Date().toISOString(),
  storage: null,
} as Workspace;

function show(over: Partial<Parameters<typeof TreePane>[0]> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <TreePane
          workspace={WORKSPACE}
          pod={undefined as unknown as Pod | undefined}
          tree={TREE}
          journey={undefined}
          selection={{ boId: 5, componentId: PERSON_NAME.id }}
          admin={false}
          onPickBo={() => {}}
          onPickComponent={() => {}}
          onEditStructure={() => {}}
          {...over}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

const edge = () => screen.getByRole('separator', { name: 'Resize HDL structure' });
const pane = () => screen.getByRole('complementary', { name: 'HDL structure' });
const widthOf = () => pane().style.getPropertyValue('--tree-w');

/** A drag of the edge, in CSS pixels from where it started. */
function drag(by: number) {
  fireEvent(edge(), new MouseEvent('pointerdown', { bubbles: true, clientX: 300 }));
  fireEvent(window, new MouseEvent('pointermove', { bubbles: true, clientX: 300 + by }));
  fireEvent(window, new MouseEvent('pointerup', { bubbles: true }));
}

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe('the HDL structure pane', () => {
  it('starts at its own width, set as a property the layout can override', () => {
    show();
    // Not an inline `width`: the stacked layout under 1100px sets 100% from a
    // stylesheet, which an inline width would outrank.
    expect(widthOf()).toBe('250px');
    expect(pane().style.width).toBe('');
  });

  it('follows the edge as it is dragged', () => {
    show();
    drag(90);
    expect(widthOf()).toBe('340px');
    expect(edge()).toHaveAttribute('aria-valuenow', '340');
  });

  it('cannot be dragged narrower or wider than it works at', () => {
    show();
    drag(-400);
    expect(widthOf()).toBe('190px');
    drag(900);
    expect(widthOf()).toBe('520px');
  });

  it('is remembered where it was left, and read back clamped', () => {
    show();
    drag(50);
    expect(localStorage.getItem('charlie-tree-width')).toBe('300');

    // A width kept before these bounds existed does not survive as it was.
    localStorage.setItem('charlie-tree-width', '4000');
    show();
    expect(screen.getAllByRole('separator')[1]).toHaveAttribute('aria-valuenow', '520');
  });

  it('moves by the keyboard, and goes back on Home', async () => {
    const user = userEvent.setup();
    show();
    edge().focus();
    await user.keyboard('{ArrowRight}');
    expect(widthOf()).toBe('266px');
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(widthOf()).toBe('218px');
    await user.keyboard('{Home}');
    expect(widthOf()).toBe('250px');
  });

  it('carries a grip on that edge, and a press on it is the edge being pressed', () => {
    show();
    // The icon is what says the edge can be dragged; it must not take the
    // press for itself, or the pane would only move when the 2px of handle
    // beside it was hit.
    const grip = pane().querySelector('.tree-resize-grip');
    expect(grip).not.toBeNull();
    expect(edge()).toContainElement(grip as HTMLElement);
    fireEvent(grip as HTMLElement, new MouseEvent('pointerdown', { bubbles: true, clientX: 300 }));
    fireEvent(window, new MouseEvent('pointermove', { bubbles: true, clientX: 360 }));
    fireEvent(window, new MouseEvent('pointerup', { bubbles: true }));
    expect(widthOf()).toBe('310px');
  });

  it('goes back to where it started on a double click', async () => {
    const user = userEvent.setup();
    show();
    drag(120);
    expect(widthOf()).toBe('370px');
    await user.dblClick(edge());
    expect(widthOf()).toBe('250px');
  });
});

/* The tree as a tree: one tab stop, the arrows walking it, and the carets
 * answering a keyboard. Every node used to be its own tab stop, and the
 * carets were spans wearing `role="button"` - which a keyboard cannot press
 * at all, so a node with children could only be opened with a mouse. */
describe('walking the tree', () => {
  /** By its key, because a workspace can hold a business object and a
   *  component of the same name - this one does. */
  const node = (key: string) => document.querySelector<HTMLElement>(`[data-node="${key}"]`)!;
  const MODULE = 'm1';
  const BO = 'b5';
  const WORKER_NODE = `c${WORKER.id}`;
  const NAME_NODE = `c${PERSON_NAME.id}`;

  it('is one tab stop, and it is on what the page already has open', () => {
    show();
    const stops = screen.getAllByRole('treeitem').filter((n) => n.tabIndex === 0);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toBe(node(NAME_NODE));
  });

  it('walks what is on screen with the arrows', async () => {
    show();
    node(NAME_NODE).focus();
    await userEvent.keyboard('{ArrowUp}');
    await waitFor(() => expect(node(WORKER_NODE)).toHaveFocus());
    await userEvent.keyboard('{Home}');
    await waitFor(() => expect(node(MODULE)).toHaveFocus());
  });

  it('chooses a component with Enter', async () => {
    const onPickComponent = vi.fn();
    show({ onPickComponent, selection: { boId: 5, componentId: null } });
    node(BO).focus();
    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() => expect(node(WORKER_NODE)).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    expect(onPickComponent).toHaveBeenCalledWith(WORKER.id);
  });

  it('shuts and opens a module with the arrows', async () => {
    show();
    node(MODULE).focus();
    await userEvent.keyboard('{ArrowLeft}');
    // The module is shut, so nothing below it is on screen any more.
    expect(node(NAME_NODE)).toBeNull();
    await userEvent.keyboard('{ArrowRight}');
    expect(node(NAME_NODE)).not.toBeNull();
  });

  it('says how deep each node is, and groups what it holds', () => {
    show();
    expect(node(MODULE)).toHaveAttribute('aria-level', '1');
    expect(node(BO)).toHaveAttribute('aria-level', '2');
    expect(node(WORKER_NODE).closest('[role="group"]')).not.toBeNull();
  });

  it('opens a node from the keyboard through its caret', async () => {
    show();
    const caret = screen.getByRole('button', { name: /Collapse Core HR/ });
    // A button, so it can be pressed rather than only clicked.
    expect(caret.tagName).toBe('BUTTON');
    await userEvent.click(caret);
    expect(screen.getByRole('button', { name: /Expand Core HR/ })).toBeInTheDocument();
  });
});

describe('folded to a rail', () => {
  const RAIL = 'Show HDL structure';

  it('opens the tree again on hover, and closes it on the way out', async () => {
    localStorage.setItem('charlie-tree-collapsed', '1');
    show();
    const rail = screen.getByRole('button', { name: RAIL });
    expect(screen.queryByRole('tree')).not.toBeInTheDocument();
    await userEvent.hover(rail);
    expect(screen.getByRole('tree')).toBeInTheDocument();
    await userEvent.unhover(rail.parentElement!);
    await waitFor(() => expect(screen.queryByRole('tree')).not.toBeInTheDocument());
  });

  it('keeps it open when the rail is clicked', async () => {
    localStorage.setItem('charlie-tree-collapsed', '1');
    show();
    await userEvent.click(screen.getByRole('button', { name: RAIL }));
    expect(screen.getByRole('tree')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: RAIL })).not.toBeInTheDocument();
    expect(localStorage.getItem('charlie-tree-collapsed')).toBe('0');
  });

  it('has no edge to drag while it is only a peek', async () => {
    localStorage.setItem('charlie-tree-collapsed', '1');
    show();
    await userEvent.hover(screen.getByRole('button', { name: RAIL }));
    expect(screen.queryByRole('separator', { name: 'Resize HDL structure' })).not.toBeInTheDocument();
  });
});
