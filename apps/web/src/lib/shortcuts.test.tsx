/* A page's own keys: when they fire, and the times they must not.
 *
 * The times they must not are the point. A console that ran `n` while
 * somebody was typing a rule's name, or while a dialog was open over the
 * page, would be a console where the keyboard was unsafe - so those are what
 * is pinned down here, along with the sheet that says what the keys are.
 */

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { PageKeys, ShortcutsProvider } from './ShortcutsProvider';
import { usePageShortcuts, type ShellKeys, type Shortcut } from './shortcuts';

function Page({ shortcuts, children }: { shortcuts: Shortcut[]; children?: React.ReactNode }) {
  usePageShortcuts(shortcuts);
  return <>{children}</>;
}

function show(shortcuts: Shortcut[], children?: React.ReactNode, shell?: ShellKeys) {
  render(
    <ShortcutsProvider shell={shell}>
      <Page shortcuts={shortcuts}>{children}</Page>
    </ShortcutsProvider>,
  );
}

/** A shell to press keys against: two places to go, and its own two keys. */
function aShell(go = vi.fn(), theme = vi.fn(), nav = vi.fn()): ShellKeys {
  return {
    places: [
      { key: 'w', label: 'Workspaces', path: '/workspaces' },
      { key: 'r', label: 'Run history', path: '/runs' },
    ],
    go,
    actions: [
      { key: 'T', label: 'Switch to dark theme', run: theme },
      { key: 'N', label: 'Hide navigation', run: nav },
    ],
  };
}

describe('a page’s keys', () => {
  it('fires the one that was pressed, and nothing else', async () => {
    const New = vi.fn();
    const test = vi.fn();
    show([
      { key: 'n', label: 'New rule', run: New },
      { key: 't', label: 'Run test', run: test },
    ]);
    await userEvent.keyboard('n');
    expect(New).toHaveBeenCalledOnce();
    expect(test).not.toHaveBeenCalled();
  });

  it('does nothing while somebody is typing', async () => {
    const New = vi.fn();
    show([{ key: 'n', label: 'New rule', run: New }], <input aria-label="Rule name" />);
    await userEvent.type(screen.getByLabelText('Rule name'), 'name');
    expect(New).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Rule name')).toHaveValue('name');
  });

  it('does nothing while a dialog is over the page', async () => {
    // The dialog is the page then, and its own keys are what matters.
    const New = vi.fn();
    show([{ key: 'n', label: 'New rule', run: New }], <div role="dialog">Editing a rule</div>);
    await userEvent.keyboard('n');
    expect(New).not.toHaveBeenCalled();
  });

  it('leaves the browser’s own combinations alone', async () => {
    const New = vi.fn();
    show([{ key: 'n', label: 'New rule', run: New }]);
    await userEvent.keyboard('{Control>}n{/Control}');
    expect(New).not.toHaveBeenCalled();
  });

  it('ignores one that is offered but not available right now', async () => {
    const edit = vi.fn();
    show([{ key: 'e', label: 'Edit — select a rule first', disabled: true, run: edit }]);
    await userEvent.keyboard('e');
    expect(edit).not.toHaveBeenCalled();
  });

  it('runs against the page as it stands, not as it was when the key was registered', async () => {
    // The label and the key are the same throughout, so nothing re-registers
    // - and the rule the action closes over still has to be the current one.
    const ran: string[] = [];
    function Live() {
      const [rule, setRule] = React.useState('first');
      usePageShortcuts([{ key: 't', label: 'Run test', run: () => ran.push(rule) }]);
      return (
        <button type="button" onClick={() => setRule('second')}>
          pick the second
        </button>
      );
    }
    render(
      <ShortcutsProvider>
        <Live />
      </ShortcutsProvider>,
    );
    await userEvent.keyboard('t');
    await userEvent.click(screen.getByRole('button', { name: 'pick the second' }));
    await userEvent.keyboard('t');
    expect(ran).toEqual(['first', 'second']);
  });

  it('takes its keys away with it when the page goes', async () => {
    const New = vi.fn();
    const { rerender } = render(
      <ShortcutsProvider>
        <Page shortcuts={[{ key: 'n', label: 'New rule', run: New }]} />
      </ShortcutsProvider>,
    );
    rerender(<ShortcutsProvider>{null}</ShortcutsProvider>);
    await userEvent.keyboard('n');
    expect(New).not.toHaveBeenCalled();
  });
});

describe('the ? sheet', () => {
  it('lists this page’s keys, and the two the shell always has', async () => {
    show([
      { key: 'n', label: 'New rule', run: vi.fn() },
      { key: 'e', label: 'Edit — select a rule first', disabled: true, run: vi.fn() },
    ]);
    await userEvent.keyboard('?');
    const sheet = screen.getByRole('note', { name: 'Keyboard shortcuts' });
    expect(sheet).toHaveTextContent('Search the console');
    expect(sheet).toHaveTextContent('New rule');
    // Listed although it cannot be used: a key that came and went as the
    // page changed would be a key nobody could learn.
    expect(sheet).toHaveTextContent('Edit — select a rule first');
  });

  it('says so on a page that has none of its own', async () => {
    show([]);
    await userEvent.keyboard('?');
    expect(screen.getByRole('note')).toHaveTextContent('This page has none of its own');
  });

  it('goes on the next key, which does nothing else', async () => {
    const New = vi.fn();
    show([{ key: 'n', label: 'New rule', run: New }]);
    await userEvent.keyboard('?');
    expect(screen.getByRole('note')).toBeInTheDocument();
    await userEvent.keyboard('n');
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    expect(New).not.toHaveBeenCalled();
  });
});

describe('a page that loads before it has keys', () => {
  it('registers them as something it renders, so the hooks never move', async () => {
    const New = vi.fn();
    render(
      <ShortcutsProvider>
        <PageKeys shortcuts={[{ key: 'n', label: 'New rule', run: New }]} />
      </ShortcutsProvider>,
    );
    await userEvent.keyboard('n');
    expect(New).toHaveBeenCalledOnce();
  });
});

describe('the shell’s own keys', () => {
  it('are capitals, so a page’s letter and the shell’s never collide', async () => {
    const theme = vi.fn();
    const test = vi.fn();
    show([{ key: 't', label: 'Run test', run: test }], undefined, aShell(vi.fn(), theme));

    await userEvent.keyboard('t');
    expect(test).toHaveBeenCalledOnce();
    expect(theme).not.toHaveBeenCalled();

    await userEvent.keyboard('T');
    expect(theme).toHaveBeenCalledOnce();
    expect(test).toHaveBeenCalledOnce();
  });

  it('are listed on the sheet as Shift and the letter', async () => {
    show([], undefined, aShell());
    await userEvent.keyboard('?');
    const sheet = screen.getByRole('note', { name: 'Keyboard shortcuts' });
    expect(sheet).toHaveTextContent('Switch to dark theme');
    expect(sheet).toHaveTextContent('⇧T');
    // And where g can go, so ? is the whole keyboard and not part of it.
    expect(sheet).toHaveTextContent('Go to a page');
    expect(sheet).toHaveTextContent('Run history');
  });
});

describe('g, and then a letter', () => {
  it('asks first: the card says where it can go, and the letter goes there', async () => {
    const go = vi.fn();
    show([], undefined, aShell(go));
    await userEvent.keyboard('g');
    const card = screen.getByRole('note', { name: 'Go to a page' });
    expect(card).toHaveTextContent('Workspaces');
    await userEvent.keyboard('w');
    expect(go).toHaveBeenCalledWith('/workspaces');
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('goes nowhere on a letter that is not on it, and nowhere on Escape', async () => {
    const go = vi.fn();
    const New = vi.fn();
    show([{ key: 'n', label: 'New rule', run: New }], undefined, aShell(go));

    await userEvent.keyboard('g');
    await userEvent.keyboard('n');
    expect(go).not.toHaveBeenCalled();
    // The letter after g belongs to g, even when the page has it too.
    expect(New).not.toHaveBeenCalled();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();

    await userEvent.keyboard('g');
    await userEvent.keyboard('{Escape}');
    expect(go).not.toHaveBeenCalled();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('is the shell’s: a page that registered g never sees it', async () => {
    const go = vi.fn();
    const mine = vi.fn();
    show([{ key: 'g', label: 'Something of my own', run: mine }], undefined, aShell(go));
    await userEvent.keyboard('g');
    expect(mine).not.toHaveBeenCalled();
    expect(screen.getByRole('note', { name: 'Go to a page' })).toBeInTheDocument();
  });

  it('does nothing in a console with nowhere to go', async () => {
    show([]);
    await userEvent.keyboard('g');
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });
});
