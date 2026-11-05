/* The SQL box, and the one key in it that does not type a character.
 *
 * Every brace in a rule stands for something: the table the rows are in, or
 * a value the rule compares against. Both have names the author gave them,
 * and neither should have to be remembered - so `{` opens the list of them
 * rather than putting a brace in, and what is picked goes in as a chip.
 */

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { RuleBind } from '../../api/core';
import { SqlEditor, type SqlEditorHandle } from './SqlEditor';
import { WILDCARD } from './sqlText';

const HIRE: RuleBind = {
  name: 'HireCodes',
  description: 'What this customer calls a hire',
  kind: 'list',
  value: 'HIRE, REHIRE',
};

function show(value = '', binds: RuleBind[] = []) {
  const onChange = vi.fn();
  const onNewBind = vi.fn();
  const handle = createRef<SqlEditorHandle>();
  const view = render(
    <SqlEditor
      id="sql"
      value={value}
      binds={binds}
      onChange={onChange}
      onNewBind={onNewBind}
      handle={handle}
      placeholder="SELECT 1"
    />,
  );
  return { onChange, onNewBind, box: screen.getByRole('textbox', { name: 'SQL' }), view };
}

describe('the braces a rule may write', () => {
  it('makes a chip of the wildcard, and of a declared variable', () => {
    const { box } = show('FROM {component} WHERE a IN ({HireCodes})', [HIRE]);
    const chips = [...box.querySelectorAll('.sql-chip')].map((c) => c.textContent);
    expect(chips).toEqual([WILDCARD, '{HireCodes}']);
    // A value reads differently from a table: one is what the rule looks at,
    // the other is what it looks for.
    expect(box.querySelector('.sql-chip.is-bind')?.textContent).toBe('{HireCodes}');
  });

  it('leaves a brace nothing declares as the text it is', () => {
    // A misspelt name must not look exactly as right as the one that works.
    const { box } = show('WHERE a IN ({HireCode})', [HIRE]);
    expect(box.querySelectorAll('.sql-chip')).toHaveLength(0);
    expect(box.textContent).toContain('{HireCode}');
  });

  it('makes a chip of a name as soon as it is declared', async () => {
    // Declaring one changes nothing about the query's text, so without this
    // the brace would stay characters until something else refilled the box.
    const { view, box } = show('WHERE a IN ({HireCodes})', []);
    expect(box.querySelectorAll('.sql-chip')).toHaveLength(0);
    view.rerender(
      <SqlEditor
        id="sql"
        value="WHERE a IN ({HireCodes})"
        binds={[HIRE]}
        onChange={vi.fn()}
        onNewBind={vi.fn()}
        handle={createRef<SqlEditorHandle>()}
        placeholder="SELECT 1"
      />,
    );
    expect(screen.getByRole('textbox', { name: 'SQL' }).querySelectorAll('.sql-chip')).toHaveLength(1);
  });
});

describe('typing a brace', () => {
  it('offers what a brace can hold here, rather than putting one in', async () => {
    const { box, onChange } = show('', [HIRE]);
    await userEvent.click(box);
    await userEvent.keyboard('{{');

    const menu = screen.getByRole('listbox', { name: 'What this brace stands for' });
    expect(menu).toBeInTheDocument();
    // The table first - every rule has one - then this rule's own values,
    // each saying what it is for.
    expect(screen.getByRole('option', { name: /\{component\}/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /\{HireCodes\}/ })).toBeInTheDocument();
    expect(menu).toHaveTextContent('What this customer calls a hire');
    // And no brace was typed.
    expect(onChange).not.toHaveBeenCalled();
  });

  it('puts the one that is picked in as a chip', async () => {
    const { box, onChange } = show('WHERE a IN ', [HIRE]);
    await userEvent.click(box);
    await userEvent.keyboard('{{');
    await userEvent.click(screen.getByRole('option', { name: /\{HireCodes\}/ }));
    expect(onChange).toHaveBeenCalledWith('WHERE a IN {HireCodes}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('offers a new one, for a name that does not exist yet', async () => {
    // Leaving the box to go and declare it is how a thought gets lost.
    const { box, onNewBind, onChange } = show('', []);
    await userEvent.click(box);
    await userEvent.keyboard('{{');
    await userEvent.click(screen.getByRole('option', { name: /New bind variable/ }));
    expect(onNewBind).toHaveBeenCalled();
    // And still no brace: the box reads itself back on the way out, so what
    // matters is that nothing it reported holds one.
    expect(onChange.mock.calls.flat().join('')).not.toContain('{');
  });

  it('is chosen from with the keyboard', async () => {
    const { box, onChange } = show('', [HIRE]);
    await userEvent.click(box);
    await userEvent.keyboard('{{');
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenCalledWith('{HireCodes}');
  });

  it('gives back the plain brace on Escape, for the query that wants one', async () => {
    const { box, onChange } = show('', [HIRE]);
    await userEvent.click(box);
    await userEvent.keyboard('{{');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onChange).toHaveBeenCalledWith('{');
  });
});
