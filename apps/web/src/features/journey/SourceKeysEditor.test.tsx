/* The Source Keys editor's dropdown: the fields of an HDL METADATA line. */

import { ToastProvider } from '@charlie/ui';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import type { Attribute } from '../../api/journey';
import { SourceKeysEditor } from './SourceKeysEditor';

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

const ATTRIBUTES = [attribute(1, 'SourceSystemOwner'), attribute(2, 'SourceSystemId')];

function open() {
  render(
    <ToastProvider>
      <SourceKeysEditor component="Worker" attributes={ATTRIBUTES} initial={[]} onSave={vi.fn()} onClose={vi.fn()} />
    </ToastProvider>,
  );
  return screen.getByLabelText('Select source key attribute');
}

it('starts with the component mapped to its own name, which is what the .dat uses', () => {
  // The entity in METADATA|<entity>|… falls back to the component's name on
  // the server whether or not anybody says so here. Said here, it can be read
  // and changed instead of being a default nobody can see.
  open();
  const line = screen.getByRole('button', { name: 'Edit Worker' });
  expect(within(line).getByText('{Worker}')).toBeInTheDocument();
  expect(within(line).getByText('Worker')).toBeInTheDocument();
});

it('does not overwrite an entity somebody has already chosen', () => {
  render(
    <ToastProvider>
      <SourceKeysEditor
        component="Worker"
        attributes={ATTRIBUTES}
        initial={[{ key: 'Worker', value: 'Contingent Worker' }]}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />
    </ToastProvider>,
  );
  const line = screen.getByRole('button', { name: 'Edit Worker' });
  expect(within(line).getByText('Contingent Worker')).toBeInTheDocument();
  expect(within(line).queryByText('Worker')).not.toBeInTheDocument();
});

it('shows a component line that holds only its own token as the name', async () => {
  // "{Worker} = {Worker}" is the name the long way round: the server resolves
  // that token to exactly the name it stands for, so the .dat is the same and
  // only the reading is circular.
  render(
    <ToastProvider>
      <SourceKeysEditor
        component="Worker"
        attributes={ATTRIBUTES}
        initial={[{ key: 'Worker', value: '{Worker}' }]}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />
    </ToastProvider>,
  );
  const line = screen.getByRole('button', { name: 'Edit Worker' });
  expect(within(line).getByText('Worker')).toBeInTheDocument();
  expect(within(line).queryByText('{Worker}', { selector: 'div' })).not.toBeInTheDocument();
});

it('does not offer the component its own token on its own line', async () => {
  const user = userEvent.setup();
  const select = open();
  expect(screen.getByRole('button', { name: '{Worker}' })).toBeInTheDocument();

  await user.selectOptions(select, 'Worker');
  expect(screen.queryByRole('button', { name: '{Worker}' })).not.toBeInTheDocument();
});

it('offers every field of the METADATA line, the entity included', () => {
  const options = within(open())
    .getAllByRole('option')
    .map((o) => o.textContent);
  expect(options).toEqual(['METADATA', 'Worker', 'SourceSystemOwner', 'SourceSystemId']);
});

it('brings up what an attribute is already filled with, rather than an empty box', async () => {
  // Without this an existing source key can only be replaced from memory:
  // the box is blank and Save on a blank box is refused.
  const user = userEvent.setup();
  render(
    <ToastProvider>
      <SourceKeysEditor
        component="Worker"
        attributes={ATTRIBUTES}
        initial={[{ key: 'SourceSystemId', value: '{PersonNumber}_{Iterator}' }]}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />
    </ToastProvider>,
  );
  await user.selectOptions(screen.getByLabelText('Select source key attribute'), 'SourceSystemId');
  expect(screen.getByLabelText('Value for SourceSystemId')).toHaveValue('{PersonNumber}_{Iterator}');

  // And one with nothing on it clears the box for what is typed next.
  await user.selectOptions(screen.getByLabelText('Select source key attribute'), 'SourceSystemOwner');
  expect(screen.getByLabelText('Value for SourceSystemOwner')).toHaveValue('');
});

it('opens a filled value for editing when it is clicked', async () => {
  const user = userEvent.setup();
  render(
    <ToastProvider>
      <SourceKeysEditor
        component="Worker"
        attributes={ATTRIBUTES}
        initial={[{ key: 'SourceSystemOwner', value: 'LEGACY' }]}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />
    </ToastProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'Edit SourceSystemOwner' }));
  expect(screen.getByLabelText('Value for SourceSystemOwner')).toHaveValue('LEGACY');
});

it('offers a chip per iterator, so a count goes into a key without being remembered', async () => {
  const user = userEvent.setup();
  render(
    <ToastProvider>
      <SourceKeysEditor
        component="Worker"
        attributes={ATTRIBUTES}
        initial={[]}
        iterators={[{ label: 'Relationship', attribute: 'ActionCode', values: ['REHIRE'], resetOn: ['PersonNumber'] }]}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />
    </ToastProvider>,
  );
  await user.selectOptions(screen.getByLabelText('Select source key attribute'), 'SourceSystemId');
  // Only the named count is offered: bare {Iterator} is the row's position in
  // the sheet, which is not a count of anything, so it is not a chip.
  expect(screen.queryByRole('button', { name: 'Iterator' })).toBeNull();
  await user.click(screen.getByRole('button', { name: '{Iterator:Relationship}' }));
  expect(screen.getByLabelText('Value for SourceSystemId')).toHaveValue('{Iterator:Relationship}');
});
