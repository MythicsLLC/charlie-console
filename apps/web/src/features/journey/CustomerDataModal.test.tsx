/* Upload Customer Data: the table under the file.
 *
 * The dialog exists to answer one question - is this the right workbook - and
 * the table under the file is where the answer is. It used to describe the
 * workbook already loaded, whatever file was sitting in the dialog, so the
 * counts somebody read before pressing Replace workbook were the counts
 * being replaced. Now the chosen file is read first and the table is about
 * it.
 *
 * What is checked here is that distinction, because it is the whole point:
 * the numbers on screen come from the file in the dialog, the file is read
 * without being uploaded, and a file that cannot be read says so before
 * anything is replaced.
 */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CustomerDataModal } from './CustomerDataModal';
import type { BusinessObject, Component } from '../../api/core';
import {
  NO_ACTION_CODES,
  NO_ACTION_COLUMNS,
  type ComponentState,
  type Journey,
  type WorkbookPreview,
} from '../../api/journey';

const component = (id: number, name: string): Component => ({
  id,
  name,
  mandatory: false,
  parentId: null,
  workspaceCount: 1,
  ruleCount: 0,
  attributeCount: 6,
  template: null,
});

const PERSON = component(11, 'PersonName');
const ASSIGNMENT = component(12, 'Assignment');
const BO: BusinessObject = { id: 5, name: 'Worker', components: [PERSON, ASSIGNMENT] };

const state = (over: Partial<ComponentState> & { componentId: number }): ComponentState => ({
  included: true,
  sheet: null,
  flexfields: 0,
  attributesReviewedBy: '',
  attributesReviewedAt: null,
  sourceKeys: [],
  actionColumns: NO_ACTION_COLUMNS,
  transformedAt: null,
  transformedBy: '',
  transformedRows: 0,
  transformNotes: [],
  landedRows: 0,
  landedAt: null,
  landNotes: [],
  oracleFetchedAt: null,
  validatedAt: null,
  datReviewedBy: '',
  datReviewedAt: null,
  activeRules: 0,
  ...over,
});

/* What this workspace has loaded: last month's workbook, 40 rows of it. */
const JOURNEY: Journey = {
  workspaceId: 1,
  actionCodes: NO_ACTION_CODES,
  workbooks: [
    {
      businessObjectId: BO.id,
      fileName: 'worker-september.xlsx',
      size: 4096,
      sheets: [{ name: 'PersonName', rows: 40, columns: ['PersonNumber'] }],
      uploadedBy: 'user',
      uploadedAt: new Date().toISOString(),
      status: 'Landed',
    },
  ],
  components: [
    state({
      componentId: PERSON.id,
      sheet: { name: 'PersonName', rows: 40, columns: ['PersonNumber'] },
      flexfields: 2,
    }),
    state({ componentId: ASSIGNMENT.id }),
  ],
};

/* And what the file being chosen holds: 912 rows, and no Assignment sheet. */
const PREVIEW: WorkbookPreview = {
  fileName: 'worker-october.xlsx',
  size: 9000,
  components: [
    { componentId: PERSON.id, sheet: { name: 'PersonName', rows: 912, columns: [] }, flexfields: 3 },
    { componentId: ASSIGNMENT.id, sheet: null, flexfields: 0 },
  ],
  unmatched: [],
};

/** The server's answer to the preview, or a refusal with this message. */
let refusal: string | null = null;
let preview: WorkbookPreview = PREVIEW;
/** Every write the dialog made, so a test can say it sent no upload. */
let sent: string[] = [];

function fakeApi(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  const method = init?.method ?? 'GET';
  if (method !== 'GET') sent.push(`${method} ${url}`);
  if (url.endsWith('/workbook/preview')) {
    if (refusal) {
      return Promise.resolve(
        new Response(JSON.stringify({ detail: refusal }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    return json(preview);
  }
  if (url.endsWith('/workbook')) return json(JOURNEY);
  if (url.includes('/api/workspaces') && method === 'GET') return json([]);
  return json(null);
}

const json = (body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body ?? null), { status: 200, headers: { 'content-type': 'application/json' } }),
  );

function show(onClose = () => {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <CustomerDataModal
          workspaceId={1}
          bo={BO}
          components={[PERSON, ASSIGNMENT]}
          journey={JOURNEY}
          admin
          onClose={onClose}
        />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const file = (name = 'worker-october.xlsx') =>
  new File(['anything'], name, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });

async function choose(chosen = file()) {
  await userEvent.upload(screen.getByLabelText('Choose the Customer Data workbook'), chosen);
}

/** The row of the table for one component, by the component's own button. */
const rowOf = (name: string): HTMLElement =>
  screen.getByRole('button', { name: new RegExp(`^${name}`) }).closest('.excel-sheet') as HTMLElement;

beforeEach(() => {
  refusal = null;
  preview = PREVIEW;
  sent = [];
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the table under the chosen file', () => {
  it('describes the workbook that is loaded until a file is chosen', () => {
    show();
    expect(within(rowOf('PersonName')).getByText('40 rows')).toBeInTheDocument();
  });

  it('describes the chosen file as soon as it is chosen', async () => {
    show();
    await choose();
    // The number that decides whether to replace a workbook is the new
    // file's, not the one it would replace.
    expect(await within(rowOf('PersonName')).findByText('912 rows')).toBeInTheDocument();
    expect(within(rowOf('PersonName')).queryByText('40 rows')).not.toBeInTheDocument();
    expect(screen.getByText(/would land/)).toHaveTextContent('worker-october.xlsx');
  });

  it('says a component this file has no sheet for, rather than leaving the old one', async () => {
    show();
    await choose();
    expect(await within(rowOf('Assignment')).findByText('Not in this file')).toBeInTheDocument();
  });

  it('counts the columns a mapping would be about from the chosen file', async () => {
    show();
    await waitFor(() => expect(screen.getByRole('button', { name: /^PersonName/ })).toHaveTextContent('2'));
    await choose();
    await waitFor(() => expect(screen.getByRole('button', { name: /^PersonName/ })).toHaveTextContent('3'));
  });

  it('reads the file without uploading it', async () => {
    show();
    await choose();
    await screen.findByText(/would land/);
    // Read, and nothing else: no workbook is stored and nothing is replaced
    // until the button is pressed.
    expect(sent).toEqual(['POST /api/workspaces/1/business-objects/5/workbook/preview']);
  });

  it('names the sheets no component answers to', async () => {
    preview = { ...PREVIEW, unmatched: ['Read me first'] };
    show();
    await choose();
    expect(await screen.findByText(/Read me first/)).toBeInTheDocument();
  });

  it('refuses a file the reader cannot read, before anything is replaced', async () => {
    refusal = 'No row in the first 10 of the PersonName sheet holds its attribute names.';
    show();
    await choose();
    expect(await screen.findByRole('alert')).toHaveTextContent('No row in the first 10');
    // The loaded workbook is still what the table describes.
    expect(within(rowOf('PersonName')).getByText('40 rows')).toBeInTheDocument();
  });

  it('does not offer a mapping for a file that is not uploaded yet', async () => {
    show();
    const mapping = screen.getByRole('button', { name: /^PersonName/ });
    expect(mapping).toBeEnabled();
    await choose();
    // The mapping is about the columns this workspace has loaded, which are
    // the ones this file is about to replace.
    await waitFor(() => expect(mapping).toBeDisabled());
  });
});
