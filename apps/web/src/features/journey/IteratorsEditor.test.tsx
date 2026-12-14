/* The Iterators table: as many counts as a component's extract needs, each
 * one a label, the attribute whose value decides it, the values that move it
 * on and the attributes that start it again - and what reaches the server.
 *
 * A row with no label is a row still being filled in: it stays on screen and
 * stays out of the answer. A row with no values counts every change of its
 * attribute, which the box says while it is empty. A row with nothing ticked
 * to start it again counts once down the whole sheet, which the row says
 * too: what the count started again for used to be the person number,
 * assumed, and a count of anything a person has one of per legal employer
 * had nowhere to say so. */

import { ToastProvider } from '@charlie/ui';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { valuesOf, type Attribute, type IteratorRow } from '../../api/journey';
import { IteratorsEditor } from './IteratorsEditor';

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

const ATTRIBUTES = [
  attribute(1, 'ActionCode'),
  attribute(2, 'AssignmentNumber'),
  attribute(3, 'PersonNumber'),
  attribute(4, 'LegalEmployer'),
];
const RELATIONSHIP: IteratorRow = {
  label: 'Relationship',
  attribute: 'ActionCode',
  values: ['REHIRE', 'GLB_XFER'],
  resetOn: ['PersonNumber'],
};

function open(initial: IteratorRow[] = [], component = 'Worker') {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(
    <ToastProvider>
      <IteratorsEditor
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

const lastSave = (onSave: ReturnType<typeof vi.fn>): IteratorRow[] => onSave.mock.calls.at(-1)![0] as IteratorRow[];

// ------------------------------------------------------------- what it shows
it('opens on nothing, and says what {Iterator} means until there is one', () => {
  open();
  expect(screen.getByText(/the row's position in the sheet/i)).toBeInTheDocument();
  expect(screen.queryByLabelText(/^Label for iterator/)).not.toBeInTheDocument();
});

it('shows a row per iterator, with its attribute chosen and its values written out', () => {
  open([RELATIONSHIP]);
  expect(screen.getByLabelText('Label for iterator 1')).toHaveValue('Relationship');
  expect(screen.getByLabelText('Attribute for Relationship')).toHaveValue('ActionCode');
  expect(screen.getByLabelText('Values for Relationship')).toHaveValue('REHIRE, GLB_XFER');
  // And the token a source key names it by, so nobody has to remember it.
  expect(screen.getByText('{Iterator:Relationship}')).toBeInTheDocument();
});

it('says what an empty values box means, naming the column it would watch', async () => {
  const user = userEvent.setup();
  open([{ label: 'Assignment', attribute: 'AssignmentNumber', values: [], resetOn: ['PersonNumber'] }]);
  expect(screen.getByText(/counts every change of AssignmentNumber/i)).toBeInTheDocument();
  await user.type(screen.getByLabelText('Values for Assignment'), 'A1');
  expect(screen.queryByText(/counts every change of/i)).not.toBeInTheDocument();
});

it('falls back to "the column" while no attribute is chosen', () => {
  open([{ label: 'Assignment', attribute: '', values: [], resetOn: ['PersonNumber'] }]);
  expect(screen.getByText(/counts every change of the column/i)).toBeInTheDocument();
});

// ------------------------------------------------------------ what it writes
it('adds an iterator and writes it as each field is left', async () => {
  const user = userEvent.setup();
  const { onSave } = open();
  await user.click(screen.getByRole('button', { name: /Add an iterator/ }));

  // A row with no label yet is a row still being filled in: on screen, and
  // out of the answer.
  await user.click(screen.getByLabelText('Label for iterator 1'));
  await user.tab();
  expect(onSave).not.toHaveBeenCalled();

  await user.type(screen.getByLabelText('Label for iterator 1'), 'Relationship');
  await user.tab();
  await waitFor(() =>
    expect(lastSave(onSave)).toEqual([{ label: 'Relationship', attribute: '', values: [], resetOn: [] }]),
  );

  await user.selectOptions(screen.getByLabelText('Attribute for Relationship'), 'ActionCode');
  await waitFor(() =>
    expect(lastSave(onSave)).toEqual([{ label: 'Relationship', attribute: 'ActionCode', values: [], resetOn: [] }]),
  );

  await user.type(screen.getByLabelText('Values for Relationship'), 'REHIRE, GLB_XFER');
  await user.tab();
  await waitFor(() => expect(lastSave(onSave)).toEqual([{ ...RELATIONSHIP, resetOn: [] }]));

  // And what starts it again, which was the person number and nobody's
  // choice: ticked here, written as the dropdown closes.
  await user.click(screen.getByRole('button', { name: 'Starts Relationship again at 1 on' }));
  await user.click(screen.getByRole('checkbox', { name: 'PersonNumber' }));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(lastSave(onSave)).toEqual([RELATIONSHIP]));
});

it('removes a row, and the whole table goes so the row can be gone', async () => {
  const user = userEvent.setup();
  const second: IteratorRow = {
    label: 'Assignment',
    attribute: 'AssignmentNumber',
    values: [],
    resetOn: ['PersonNumber'],
  };
  const { onSave } = open([RELATIONSHIP, second]);
  await user.click(screen.getByRole('button', { name: 'Remove Relationship' }));
  await waitFor(() => expect(lastSave(onSave)).toEqual([second]));
  expect(screen.queryByLabelText('Values for Relationship')).not.toBeInTheDocument();
});

it('refuses two iterators called the same thing, and writes neither', async () => {
  const user = userEvent.setup();
  const { onSave } = open([RELATIONSHIP]);
  await user.click(screen.getByRole('button', { name: /Add an iterator/ }));
  await user.type(screen.getByLabelText('Label for iterator 2'), 'relationship');
  await user.tab();
  // The toast is said twice over - once where it is seen and once in the
  // live region that announces it - so this asks for the one on screen.
  expect(await screen.findByText(/Two iterators are both called relationship/, { selector: '.toast' })).toBeVisible();
  expect(onSave).not.toHaveBeenCalled();
});

it('writes what is typed and not yet left on the way out', async () => {
  const user = userEvent.setup();
  const { onSave, onClose } = open();
  await user.click(screen.getByRole('button', { name: /Add an iterator/ }));
  await user.type(screen.getByLabelText('Label for iterator 1'), 'Relationship');
  await user.click(screen.getByRole('button', { name: 'Done' }));
  await waitFor(() =>
    expect(lastSave(onSave)).toEqual([{ label: 'Relationship', attribute: '', values: [], resetOn: [] }]),
  );
  expect(onClose).toHaveBeenCalled();
});

it('keeps an attribute the component no longer carries, and says what it is', () => {
  open([{ ...RELATIONSHIP, attribute: 'ACTION_TYPE' }]);
  const chosen = screen.getByLabelText('Attribute for Relationship');
  expect(chosen).toHaveValue('ACTION_TYPE');
  expect(screen.getByRole('option', { name: /ACTION_TYPE — not an attribute of Worker/ })).toBeInTheDocument();
});

// ------------------------------------------------- what starts a count again
it('says what is ticked, and what nothing ticked means', async () => {
  const user = userEvent.setup();
  open([{ ...RELATIONSHIP, resetOn: [] }]);
  const field = screen.getByRole('button', { name: 'Starts Relationship again at 1 on' });
  expect(field).toHaveTextContent(/Nothing/);
  expect(screen.getByText(/one count down the sheet/i)).toBeInTheDocument();

  await user.click(field);
  await user.click(screen.getByRole('checkbox', { name: 'PersonNumber' }));
  expect(field).toHaveTextContent('PersonNumber');
  expect(screen.queryByText(/one count down the sheet/i)).not.toBeInTheDocument();
});

it('keeps the panel open across a combination, and writes it once on the way out', async () => {
  const user = userEvent.setup();
  const { onSave } = open([{ ...RELATIONSHIP, resetOn: [] }]);
  await user.click(screen.getByRole('button', { name: 'Starts Relationship again at 1 on' }));

  // A combination is picked a box at a time, so the panel does not shut on
  // the first one - and nothing is written until it does.
  await user.click(screen.getByRole('checkbox', { name: 'PersonNumber' }));
  await user.click(screen.getByRole('checkbox', { name: 'LegalEmployer' }));
  expect(onSave).not.toHaveBeenCalled();

  await user.keyboard('{Escape}');
  await waitFor(() =>
    expect(lastSave(onSave)).toEqual([{ ...RELATIONSHIP, resetOn: ['PersonNumber', 'LegalEmployer'] }]),
  );
  // In the order the attributes are offered, so the same combination reads
  // the same way whichever box was ticked first.
  expect(screen.getByRole('button', { name: 'Starts Relationship again at 1 on' })).toHaveTextContent(
    'PersonNumber, LegalEmployer',
  );
});

it('unticks one, and clears the lot', async () => {
  const user = userEvent.setup();
  const { onSave } = open([{ ...RELATIONSHIP, resetOn: ['PersonNumber', 'LegalEmployer'] }]);
  const field = screen.getByRole('button', { name: 'Starts Relationship again at 1 on' });
  await user.click(field);
  await user.click(screen.getByRole('checkbox', { name: 'LegalEmployer' }));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(lastSave(onSave)).toEqual([RELATIONSHIP]));

  await user.click(field);
  await user.click(screen.getByRole('button', { name: /Clear/ }));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(lastSave(onSave)).toEqual([{ ...RELATIONSHIP, resetOn: [] }]));
});

it('keeps an attribute the component no longer carries among what starts it again', async () => {
  const user = userEvent.setup();
  open([{ ...RELATIONSHIP, resetOn: ['PERSON_NUM'] }]);
  const field = screen.getByRole('button', { name: 'Starts Relationship again at 1 on' });
  expect(field).toHaveTextContent('PERSON_NUM');
  await user.click(field);
  // Still on file, so still on the list, saying what it is rather than
  // dropping off and taking the answer with it.
  expect(screen.getByRole('checkbox', { name: /PERSON_NUM.*not an attribute of Worker/ })).toBeChecked();
});

it('starts a new iterator on nothing, rather than guessing the person number', async () => {
  const user = userEvent.setup();
  const { onSave } = open();
  await user.click(screen.getByRole('button', { name: /Add an iterator/ }));
  await user.type(screen.getByLabelText('Label for iterator 1'), 'Relationship');
  await user.tab();
  await waitFor(() => expect(lastSave(onSave)[0]!.resetOn).toEqual([]));
  expect(screen.getByText(/one count down the sheet/i)).toBeInTheDocument();
});

// -------------------------------------------------------------- the values
it('reads a box of values the way the server matches them', () => {
  expect(valuesOf('REHIRE, GLB_XFER')).toEqual(['REHIRE', 'GLB_XFER']);
  expect(valuesOf(' rehire ,, REHIRE , Re  Hire ')).toEqual(['rehire', 'Re Hire']);
  expect(valuesOf('')).toEqual([]);
  expect(valuesOf(' , ')).toEqual([]);
});
