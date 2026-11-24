/* The Action Codes dialog: the workspace's words for the five events, the
 * column this component reads them in, and what reaches the server. */

import { ToastProvider } from '@charlie/ui';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { codesOf, NO_ACTION_CODES, NO_ACTION_COLUMNS, type Attribute } from '../../api/journey';
import { ActionCodesEditor, type Answer } from './ActionCodesEditor';

const attribute = (id: number, name: string): Attribute => ({
  id,
  name,
  dataType: 'VARCHAR',
  required: false,
  key: false,
  included: true,
  column: '',
  flexfield: false,
  sourceColumn: '',
  declaredType: '' as const,
  removed: false,
  lookup: '',
  lookups: [],
  lookupSource: 'catalog',
  transformation: '',
  instanceDataType: '',
  instanceDataTypes: [],
  dataTypeAmbiguous: false,
  instanceRequired: null,
  userKeyNames: [],
  helperText: '',
  instanceLoadedAt: null,
  overridden: false,
});

const ATTRIBUTES = [attribute(1, 'AssignmentNumber'), attribute(2, 'ACTION_TYPE')];
const NOTHING: Answer = { codes: NO_ACTION_CODES, columns: NO_ACTION_COLUMNS };

function open(initial: Answer = NOTHING, component = 'Worker') {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(
    <ToastProvider>
      <ActionCodesEditor
        component={component}
        attributes={ATTRIBUTES}
        initial={initial}
        onSave={onSave}
        onClose={onClose}
      />
    </ToastProvider>,
  );
  return { onSave, onClose };
}

it('asks for the five events, and says what each one does to the count', () => {
  open();
  for (const label of ['Hire', 'Rehire', 'Global transfer', 'Change legal employer', 'Assignment change']) {
    expect(screen.getByLabelText(new RegExp(`^${label}`))).toBeInTheDocument();
  }
  // Only three of them move it on. A hire opens a person's first
  // relationship, which their first row is counted as anyway.
  expect(screen.getByLabelText(/^Hire/)).toHaveAccessibleName(/opens the first one/);
  for (const label of ['Rehire', 'Global transfer', 'Change legal employer']) {
    expect(screen.getByLabelText(new RegExp(`^${label}`))).toHaveAccessibleName(/opens the next one/);
  }
  expect(screen.getByLabelText(/^Assignment change/)).toHaveAccessibleName(/happens inside one/);
});

it('sends the words and the columns together as each field is left, cleaned', async () => {
  const user = userEvent.setup();
  const { onSave } = open();

  await user.type(screen.getByLabelText(/^Hire/), 'HIRE, NEW HIRE ,, hire');
  await user.tab();

  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  // Trimmed, blanks dropped, a code typed twice held once - and the events
  // nobody answered sent as "this customer has none of them".
  expect(onSave).toHaveBeenCalledWith({
    codes: {
      hire: ['HIRE', 'NEW HIRE'],
      rehire: [],
      globalTransfer: [],
      changeLegalEmployer: [],
      assignmentChange: [],
    },
    columns: NO_ACTION_COLUMNS,
  });
});

it('offers the component its own attributes as the column holding the action', async () => {
  const user = userEvent.setup();
  const { onSave } = open(NOTHING, 'Assignment');
  const where = screen.getByLabelText(/^Action column/);
  expect(where).toHaveValue('');
  expect(screen.getByRole('option', { name: /Automatic — ActionCode/ })).toBeInTheDocument();
  // Whose rows these are is not a question: it is the person number.
  expect(screen.queryByLabelText(/^Count per/)).not.toBeInTheDocument();

  await user.selectOptions(where, 'ACTION_TYPE');

  await waitFor(() =>
    expect(onSave).toHaveBeenLastCalledWith({ codes: NO_ACTION_CODES, columns: { action: 'ACTION_TYPE' } }),
  );
});

it('keeps a chosen column the component no longer carries, and says so', () => {
  open({ codes: NO_ACTION_CODES, columns: { action: 'EVENT_CODE' } });
  expect(screen.getByLabelText(/^Action column/)).toHaveValue('EVENT_CODE');
  expect(screen.getByRole('option', { name: /EVENT_CODE — not an attribute of Worker/ })).toBeInTheDocument();
});

it('brings up what the workspace was already told, so it can be read and changed', async () => {
  const user = userEvent.setup();
  const { onSave, onClose } = open({
    codes: { ...NO_ACTION_CODES, hire: ['HIRE', 'ADD_CWK'] },
    columns: NO_ACTION_COLUMNS,
  });
  expect(screen.getByLabelText(/^Hire/)).toHaveValue('HIRE, ADD_CWK');

  // Nothing touched is nothing sent.
  await user.click(screen.getByRole('button', { name: 'Done' }));
  expect(onSave).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalled();
});

it('writes a code typed and not yet left on the way out', async () => {
  const user = userEvent.setup();
  const { onSave } = open();
  await user.type(screen.getByLabelText(/^Assignment change/), 'ASG_CHANGE');
  await user.click(screen.getByRole('button', { name: 'Done' }));
  await waitFor(() =>
    expect(onSave).toHaveBeenCalledWith({
      codes: { ...NO_ACTION_CODES, assignmentChange: ['ASG_CHANGE'] },
      columns: NO_ACTION_COLUMNS,
    }),
  );
});

it('reads codes the way the server reads them back', () => {
  expect(codesOf('HIRE, NEW  HIRE\nhire ,, ')).toEqual(['HIRE', 'NEW HIRE']);
  expect(codesOf('')).toEqual([]);
});
