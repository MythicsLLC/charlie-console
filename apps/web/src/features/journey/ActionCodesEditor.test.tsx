/* The Action Codes dialog: the workspace's words for the three events that
 * open the next work relationship, the column this component reads them in,
 * and what reaches the server.
 *
 * Only those three are asked for, because only those three move the count on.
 * A hire and an assignment change are still held, so a workspace that
 * answered them while the dialog asked keeps its words and can see them. */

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

it('asks for the three events that open the next relationship, and nothing else', () => {
  open();
  // Three boxes, because three events move the count on. Each says so.
  for (const label of ['Rehire', 'Global transfer', 'Change legal employer']) {
    expect(screen.getByLabelText(new RegExp(`^${label}`))).toHaveAccessibleName(/opens the next one/);
  }
  // A hire opens a person's first relationship, which their first row is
  // counted as anyway; an assignment change happens inside the one it is
  // already in, which is what every action nobody named does. Neither ever
  // moved a number, so neither is a box to fill in.
  expect(screen.queryByLabelText(/^Hire/)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/^Assignment change/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Still on file/)).not.toBeInTheDocument();
});

it('still shows a word on file for an event it no longer asks for, so it can be taken back', async () => {
  const user = userEvent.setup();
  // Answered while the dialog still asked. Dropping the box would leave the
  // word on the transform's report with nowhere to go and change it.
  const { onSave } = open({
    codes: { ...NO_ACTION_CODES, hire: ['HIRE', 'ADD_CWK'], rehire: ['REHIRE'] },
    columns: NO_ACTION_COLUMNS,
  });
  expect(screen.getByText(/Still on file/)).toBeInTheDocument();
  const hire = screen.getByLabelText(/^Hire/);
  expect(hire).toHaveValue('HIRE, ADD_CWK');
  expect(hire).toHaveAccessibleName(/moves no count/);
  // An assignment change was never answered, so there is no box for it.
  expect(screen.queryByLabelText(/^Assignment change/)).not.toBeInTheDocument();

  await user.clear(hire);
  await user.tab();

  // Emptied, it goes - and the three that are asked for are untouched.
  await waitFor(() =>
    expect(onSave).toHaveBeenCalledWith({
      codes: { ...NO_ACTION_CODES, rehire: ['REHIRE'] },
      columns: NO_ACTION_COLUMNS,
    }),
  );
});

it('leaves a word on file alone while the three it asks for are answered', async () => {
  const user = userEvent.setup();
  const { onSave } = open({
    codes: { ...NO_ACTION_CODES, assignmentChange: ['ASG_CHANGE'] },
    columns: NO_ACTION_COLUMNS,
  });

  await user.type(screen.getByLabelText(/^Rehire/), 'REHIRE');
  await user.tab();

  // Nothing drops an answer somebody gave: the word goes back as it was.
  await waitFor(() =>
    expect(onSave).toHaveBeenCalledWith({
      codes: { ...NO_ACTION_CODES, rehire: ['REHIRE'], assignmentChange: ['ASG_CHANGE'] },
      columns: NO_ACTION_COLUMNS,
    }),
  );
});

it('sends the words and the columns together as each field is left, cleaned', async () => {
  const user = userEvent.setup();
  const { onSave } = open();

  await user.type(screen.getByLabelText(/^Rehire/), 'REHIRE, RE HIRE ,, rehire');
  await user.tab();

  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  // Trimmed, blanks dropped, a code typed twice held once - and the events
  // nobody answered sent as "this customer has none of them".
  expect(onSave).toHaveBeenCalledWith({
    codes: {
      hire: [],
      rehire: ['REHIRE', 'RE HIRE'],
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
    codes: { ...NO_ACTION_CODES, rehire: ['REHIRE', 'RE-HIRE'] },
    columns: NO_ACTION_COLUMNS,
  });
  expect(screen.getByLabelText(/^Rehire/)).toHaveValue('REHIRE, RE-HIRE');

  // Nothing touched is nothing sent.
  await user.click(screen.getByRole('button', { name: 'Done' }));
  expect(onSave).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalled();
});

it('writes a code typed and not yet left on the way out', async () => {
  const user = userEvent.setup();
  const { onSave } = open();
  await user.type(screen.getByLabelText(/^Change legal employer/), 'LEG_EMP_CHG');
  await user.click(screen.getByRole('button', { name: 'Done' }));
  await waitFor(() =>
    expect(onSave).toHaveBeenCalledWith({
      codes: { ...NO_ACTION_CODES, changeLegalEmployer: ['LEG_EMP_CHG'] },
      columns: NO_ACTION_COLUMNS,
    }),
  );
});

it('reads codes the way the server reads them back', () => {
  expect(codesOf('REHIRE, RE  HIRE\nrehire ,, ')).toEqual(['REHIRE', 'RE HIRE']);
  expect(codesOf('')).toEqual([]);
});
