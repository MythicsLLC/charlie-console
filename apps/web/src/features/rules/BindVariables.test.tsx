/* A rule's bind variables: declaring them, and changing one for a single
 * validation.
 *
 * What matters here is the thing the whole mechanism is for. Declaring a
 * value gives it a name the SQL can carry, so the rule's logic never holds a
 * customer's word; and changing a value for one test or one workspace leaves
 * the declaration - and so the rule - exactly as it was.
 */

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { RuleBind } from '../../api/core';
import { BindValues, BindVariables, BindVariablesDialog } from './BindVariables';
import { bindsProblem, undeclared, unused, usable } from './bindText';

const FLAGGED: RuleBind = {
  name: 'Flagged',
  description: 'The legislations this customer loads nothing under',
  kind: 'list',
  value: 'US, CA',
};

const SQL = 'SELECT line_number FROM {component} WHERE "LegislationCode" IN ({Flagged})';

describe('what the SQL names and what is declared', () => {
  it('tells a brace nothing declares from a declaration nothing names', () => {
    // The wildcard is a table, not a value, so it is neither.
    expect(undeclared(SQL, [FLAGGED])).toEqual([]);
    expect(unused(SQL, [FLAGGED])).toEqual([]);

    // A misspelt brace is named, which is what the author has to go and fix.
    expect(undeclared('WHERE a IN ({Flaged})', [FLAGGED])).toEqual(['Flaged']);
    // And a declaration the query never names changes nothing, which is
    // worth knowing before somebody spends an afternoon on its value.
    expect(unused('WHERE a IS NULL', [FLAGGED])).toEqual(['Flagged']);
    // However the braces were typed.
    expect(undeclared('IN ({ flagged })', [FLAGGED])).toEqual([]);
  });
});

/* The editor's rows. `onChange` is a keystroke and `onCommit` is worth a
 * request, which is the split that keeps this from saving per character. */
function declare(binds: RuleBind[], sql = SQL) {
  const onChange = vi.fn();
  const onCommit = vi.fn();
  const onInsert = vi.fn();
  render(<BindVariables binds={binds} sql={sql} onChange={onChange} onCommit={onCommit} onInsert={onInsert} />);
  return { onChange, onCommit, onInsert };
}

describe('declaring the values a rule compares against', () => {
  it('takes a name, what it is for, how it is read and its value', async () => {
    const { onChange } = declare([{ name: '', description: '', kind: 'text', value: '' }]);
    await userEvent.type(screen.getByLabelText('Bind variable 1 name'), 'F');
    expect(onChange).toHaveBeenCalledWith([{ name: 'F', description: '', kind: 'text', value: '' }]);
    // The three kinds say what the value becomes in the query, which is the
    // question somebody choosing between them is asking.
    expect(screen.getByRole('option', { name: 'List (comma-separated)' })).toBeInTheDocument();
  });

  it('puts the name in the SQL rather than leaving it to be retyped', async () => {
    const { onInsert } = declare([FLAGGED]);
    await userEvent.click(screen.getByRole('button', { name: '{Flagged}' }));
    expect(onInsert).toHaveBeenCalledWith('{Flagged}');
  });

  it('saves a removal as the removal, not as the state before it', async () => {
    const { onCommit } = declare([FLAGGED, { ...FLAGGED, name: 'Other' }]);
    await userEvent.click(screen.getByRole('button', { name: 'Remove bind variable 1' }));
    expect(onCommit).toHaveBeenCalledWith([{ ...FLAGGED, name: 'Other' }]);
  });

  it('does not write a request per keystroke', async () => {
    const { onChange, onCommit } = declare([FLAGGED]);
    await userEvent.type(screen.getByLabelText('Bind variable 1 value'), 'GB');
    expect(onChange).toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    // It is leaving the box that is worth writing down.
    await userEvent.tab();
    expect(onCommit).toHaveBeenCalledWith([FLAGGED]);
  });

  it('says when the SQL names a variable that is not declared', () => {
    declare([FLAGGED], 'WHERE "LegislationCode" IN ({Flaged})');
    expect(screen.getByText(/\{Flaged\}/)).toBeInTheDocument();
    expect(screen.getByText(/not declared here/)).toBeInTheDocument();
  });

  it('says when a declared variable changes nothing', () => {
    declare([FLAGGED], 'WHERE "LastName" IS NULL');
    expect(screen.getByText(/changes nothing yet/)).toBeInTheDocument();
  });
});

describe('a name the query cannot carry', () => {
  it('is said where it is typed, not when a test comes back', async () => {
    // A name is written into the query between braces and read back out by
    // a parser, so `{Hire Code}` cannot be matched. Finding that out from a
    // run that "did not pass" is finding it out three screens later.
    const { onCommit } = declare([{ ...FLAGGED, name: 'Hire Code' }]);
    expect(screen.getByText(/no spaces/)).toBeInTheDocument();
    expect(screen.getByLabelText('Bind variable 1 name')).toBeInvalid();

    // And the name they meant is one click away: typing "Hire Code" is not
    // a mistake about what they want, only about what a brace can hold.
    await userEvent.click(screen.getByRole('button', { name: 'Use Hire_Code' }));
    expect(onCommit).toHaveBeenCalledWith([{ ...FLAGGED, name: 'Hire_Code' }]);
  });

  it('says which one is the second of a name, and which is the table', () => {
    declare([FLAGGED, { ...FLAGGED, value: 'GB' }]);
    expect(screen.getByText('There is already a variable called Flagged.')).toBeInTheDocument();
    declare([{ ...FLAGGED, name: 'component' }]);
    expect(screen.getByText(/is the table the rule runs against/)).toBeInTheDocument();
  });

  it('says nothing about a row nobody has named yet', () => {
    // Unfinished is not wrong: an error under every freshly added row is an
    // error nobody reads.
    declare([{ name: '', description: '', kind: 'text', value: '' }]);
    expect(screen.queryByText(/no spaces/)).not.toBeInTheDocument();
  });

  it('is what stops the rule being saved, in one sentence', () => {
    // The server refuses these, so the editor says so rather than sending a
    // request that cannot land.
    expect(bindsProblem([FLAGGED])).toBe('');
    expect(bindsProblem([{ ...FLAGGED, name: 'Hire Code' }])).toMatch(/^Bind variable 1: /);
    expect(bindsProblem([FLAGGED, { ...FLAGGED, name: 'flagged' }])).toMatch(/^Bind variable 2: /);
  });

  it('suggests a name somebody would recognise as theirs', () => {
    expect(usable('Hire Code')).toBe('Hire_Code');
    expect(usable('  hire-code!  ')).toBe('hire_code');
    expect(usable('2024Codes')).toBe('B2024Codes');
    expect(usable('!!!')).toBe('');
  });
});

describe('the dialog they are declared in', () => {
  it('is a dialog of its own, not a field of the rule form', async () => {
    const onClose = vi.fn();
    render(
      <BindVariablesDialog
        binds={[FLAGGED]}
        sql={SQL}
        onChange={vi.fn()}
        onCommit={vi.fn()}
        onInsert={vi.fn()}
        onClose={onClose}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Bind variables' })).toBeInTheDocument();
    expect(screen.getByLabelText('Bind variable 1 name')).toHaveValue('Flagged');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('opens with a row waiting when the SQL box sent somebody here', () => {
    // The `{` menu's "New bind variable…": the name they reached for does
    // not exist yet, so the row to make it is already there.
    const onChange = vi.fn();
    render(
      <BindVariablesDialog
        binds={[]}
        sql={SQL}
        startBlank
        onChange={onChange}
        onCommit={vi.fn()}
        onInsert={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(onChange).toHaveBeenCalledWith([{ name: '', description: '', kind: 'text', value: '' }]);
  });
});

describe('changing a value for one validation', () => {
  it('shows the configured value beside the box, and sends only what differs', async () => {
    const onChange = vi.fn();
    render(<BindValues binds={[FLAGGED]} values={{}} onChange={onChange} label="this test" />);
    // Unchanged, the row reads as the library's own value and sends nothing.
    expect(screen.getByLabelText('Flagged for this test')).toHaveValue('US, CA');
    expect(screen.getByText('The value configured in the library')).toBeInTheDocument();
    // And what it is for, so the question "what does this customer call it
    // instead" has both halves in front of whoever answers it.
    expect(screen.getByText(FLAGGED.description)).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('Flagged for this test'), 'G');
    expect(onChange).toHaveBeenCalledWith({ Flagged: 'US, CAG' });
  });

  it('goes back to the configured value, rather than to a guess at it', async () => {
    const onChange = vi.fn();
    render(<BindValues binds={[FLAGGED]} values={{ Flagged: 'GB' }} onChange={onChange} label="ACME" />);
    expect(screen.getByLabelText('Flagged for ACME')).toHaveValue('GB');
    // What it would go back to is said, not only offered.
    expect(screen.getByText('US, CA')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Use configured' }));
    expect(onChange).toHaveBeenCalledWith({});
  });

  it('is not there for a rule with nothing to configure', () => {
    render(<BindValues binds={[]} values={{}} onChange={vi.fn()} label="this test" />);
    expect(screen.queryByText(/Values for/)).not.toBeInTheDocument();
  });
});
