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
import type { SchemaTable } from '../../api/runs';
import { SqlEditor, type SqlEditorHandle } from './SqlEditor';
import { WILDCARD } from './sqlText';

const HIRE: RuleBind = {
  name: 'HireCodes',
  description: 'What this customer calls a hire',
  kind: 'list',
  value: 'HIRE, REHIRE',
};

/** The rows this rule is written against, as the schema describes them. */
const PERSON: SchemaTable = {
  name: 'PersonName',
  sqlName: '"PersonName"',
  componentId: 1,
  description: 'Rows from the transformed PersonName file. One row per record.',
  reference: false,
  columns: [
    {
      name: 'line_number',
      sqlName: 'line_number',
      type: 'integer',
      note: '1-based line in the HDL file',
      kind: 'load',
      attribute: '',
      required: false,
      key: false,
    },
    {
      name: 'PersonNumber',
      sqlName: '"PersonNumber"',
      type: 'varchar(240)',
      note: 'user key',
      kind: 'template',
      attribute: 'PersonNumber',
      required: true,
      key: true,
    },
  ],
};

function show(value = '', binds: RuleBind[] = [], tables: SchemaTable[] = []) {
  const onChange = vi.fn();
  const onNewBind = vi.fn();
  const handle = createRef<SqlEditorHandle>();
  const view = render(
    <SqlEditor
      id="sql"
      value={value}
      binds={binds}
      tables={tables}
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

describe('typing a name', () => {
  it('offers the columns this rule may name, written as SQL writes them', async () => {
    const { box } = show('', [], [PERSON]);
    await userEvent.click(box);
    await userEvent.keyboard('SELECT lin');

    expect(screen.getByRole('listbox', { name: 'What fits here' })).toBeInTheDocument();
    const offered = screen.getByRole('option', { name: /line_number/ });
    expect(offered).toBeInTheDocument();
    // What it holds, beside the name: enough to pick by.
    expect(offered).toHaveTextContent('1-based line in the HDL file');
  });

  it('goes in over the word it was found by', async () => {
    // Not after it: `"Per` with `"PersonNumber"` appended is three quotes
    // and a column nothing has.
    const { box, onChange } = show('', [], [PERSON]);
    await userEvent.click(box);
    await userEvent.keyboard('SELECT "per');
    await userEvent.click(screen.getByRole('option', { name: /PersonNumber/ }));
    expect(onChange).toHaveBeenLastCalledWith('SELECT "PersonNumber"');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('leaves Enter the newline it was, until the list is being chosen from', async () => {
    // The list opens on its own while somebody types, so Enter taking an
    // offer would mean a box that sometimes writes a column name instead of
    // a line break. The arrows say the list is being used.
    const { box, onChange } = show('', [], [PERSON]);
    await userEvent.click(box);
    await userEvent.keyboard('SELECT lin{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('SELECT lin\n');

    await userEvent.keyboard('line{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('SELECT lin\nline_number');
  });

  it('is asked for between words with Ctrl+Space', async () => {
    const { box } = show('', [], [PERSON]);
    await userEvent.click(box);
    await userEvent.keyboard('SELECT ');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await userEvent.keyboard('{Control>} {/Control}');
    expect(screen.getByRole('listbox', { name: 'What fits here' })).toBeInTheDocument();
  });

  it('offers the tables after FROM, the wildcard first', async () => {
    const { box } = show('', [], [PERSON]);
    await userEvent.click(box);
    await userEvent.keyboard('SELECT line_number FROM p');
    const options = screen.getAllByRole('option').map((o) => o.textContent);
    expect(options.some((text) => text?.includes('"PersonName"'))).toBe(true);
  });
});

describe('Escape, while a list is open', () => {
  it('belongs to the list and goes no further', async () => {
    // The box sits in a dialog that closes on Escape, from a listener of its
    // own on the document. Leaving the list would take the rule with it.
    const closed = vi.fn();
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closed();
    };
    document.addEventListener('keydown', onKey, true);
    try {
      const { box } = show('', [HIRE], [PERSON]);
      await userEvent.click(box);
      await userEvent.keyboard('SELECT lin');
      expect(screen.getByRole('listbox')).toBeInTheDocument();
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      expect(closed).not.toHaveBeenCalled();

      // And with nothing open it is the dialog's again.
      await userEvent.keyboard('{Escape}');
      expect(closed).toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', onKey, true);
    }
  });
});
