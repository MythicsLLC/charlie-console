/* The Action Codes dialog: four events, the customer's words for each, and
 * what reaches the server. */

import { ToastProvider } from '@charlie/ui';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { codesOf, NO_ACTION_CODES, type ActionCodes } from '../../api/journey';
import { ActionCodesEditor } from './ActionCodesEditor';

function open(initial: ActionCodes = NO_ACTION_CODES) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(
    <ToastProvider>
      <ActionCodesEditor component="Worker" initial={initial} onSave={onSave} onClose={onClose} />
    </ToastProvider>,
  );
  return { onSave, onClose };
}

it('asks for the four events, and says which of them open a relationship', () => {
  open();
  for (const label of ['Hire', 'Rehire', 'Global transfer', 'Assignment change']) {
    expect(screen.getByLabelText(new RegExp(`^${label}`))).toBeInTheDocument();
  }
  expect(screen.getByLabelText(/^Hire/)).toHaveAccessibleName(/opens a relationship/);
  expect(screen.getByLabelText(/^Assignment change/)).toHaveAccessibleName(/happens inside one/);
});

it('sends the four together as each field is left, cleaned', async () => {
  const user = userEvent.setup();
  const { onSave } = open();

  await user.type(screen.getByLabelText(/^Hire/), 'HIRE, NEW HIRE ,, hire');
  await user.tab();

  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  // Trimmed, blanks dropped, a code typed twice held once - and the events
  // nobody answered sent as "this customer has none of them".
  expect(onSave).toHaveBeenCalledWith({
    hire: ['HIRE', 'NEW HIRE'],
    rehire: [],
    globalTransfer: [],
    assignmentChange: [],
  });
});

it('brings up what the component was already told, so it can be read and changed', async () => {
  const user = userEvent.setup();
  const { onSave, onClose } = open({ ...NO_ACTION_CODES, hire: ['HIRE', 'ADD_CWK'] });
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
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ ...NO_ACTION_CODES, assignmentChange: ['ASG_CHANGE'] }));
});

it('reads codes the way the server reads them back', () => {
  expect(codesOf('HIRE, NEW  HIRE\nhire ,, ')).toEqual(['HIRE', 'NEW HIRE']);
  expect(codesOf('')).toEqual([]);
});
