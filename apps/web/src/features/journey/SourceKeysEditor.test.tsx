/* The Source Keys editor's dropdown: the fields of an HDL METADATA line. */

import { ToastProvider } from '@charlie/ui';
import { render, screen, within } from '@testing-library/react';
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
      <SourceKeysEditor
        component="Worker"
        attributes={ATTRIBUTES}
        initial={[]}
        saving={false}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />
    </ToastProvider>,
  );
  return screen.getByLabelText('Select source key attribute');
}

it('offers every field of the METADATA line, the entity included', () => {
  const options = within(open())
    .getAllByRole('option')
    .map((o) => o.textContent);
  expect(options).toEqual(['METADATA', 'Worker', 'SourceSystemOwner', 'SourceSystemId']);
});
