/* Bringing rules in from a file.
 *
 * The thing worth testing here is that nothing about an import is a
 * surprise. The file is read against this catalog and this library before
 * anything is created, every rule in it gets a line saying what importing it
 * would do, and what cannot be imported says why instead of disappearing.
 *
 * And that what is sent is what was ticked: the dialog is the only place the
 * choice exists, so a rule somebody unticked must not travel.
 *
 * And that the whole rule can be read before it is created - the query with
 * its bind variables and their values, the reason each finding shows, what
 * happens to the flagged record - because that is what somebody is being
 * asked to accept, and a name with a badge beside it is not it.
 */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RuleImportItem, RuleImportPlan, RulePortable, RuleSkipped } from '../../api/core';
import { RuleImport } from './RuleImport';

const PORTABLE: RulePortable = {
  name: 'Legislation is US',
  description: 'Flags the records loaded against the wrong legislation',
  scope: 'component',
  module: 'Core HR',
  businessObject: 'Worker',
  component: 'PersonName',
  sql: 'SELECT line_number FROM "PersonName"',
  binds: [],
  severity: 'error',
  includeInDat: false,
  reason: '',
  generatedBy: 'manual',
  author: 'priya',
  status: 'approved',
};

const item = (over: Partial<RuleImportItem> & { index: number }): RuleImportItem => ({
  rule: PORTABLE,
  verdict: 'new',
  name: PORTABLE.name,
  note: '',
  reach: 'Core HR / Worker / PersonName',
  ...over,
});

/** What the preview answers with, and what the import does. Set per test. */
let plan: RuleImportPlan = { fileName: 'rules.json', exportedAt: null, exportedBy: 'priya', rules: [] };
let refusal: string | null = null;
let skipped: RuleSkipped[] = [];
/** What the import was actually sent. */
let sent: RulePortable[] = [];

function fakeApi(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  if (url.includes('/api/rules/import/preview')) {
    if (refusal)
      return Promise.resolve(
        new Response(JSON.stringify({ detail: refusal }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
      );
    return Promise.resolve(
      new Response(JSON.stringify(plan), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
  }
  if (url.includes('/api/rules/import')) {
    sent = (JSON.parse(String(init?.body)) as { rules: RulePortable[] }).rules;
    return Promise.resolve(
      new Response(JSON.stringify({ created: sent.map((r, i) => ({ id: i + 1, name: r.name })), skipped }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }
  return Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
}

function open(onClose = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <RuleImport onClose={onClose} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { onClose };
}

/** Hand the dialog a file, as the file picker does. */
async function chooseFile() {
  const file = new File([JSON.stringify({ format: 'charlie.rules/1', rules: [] })], 'rules.json', {
    type: 'application/json',
  });
  await userEvent.upload(screen.getByLabelText('Choose a rule file'), file);
}

beforeEach(() => {
  plan = { fileName: 'rules.json', exportedAt: null, exportedBy: 'priya', rules: [] };
  refusal = null;
  skipped = [];
  sent = [];
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});
afterEach(() => vi.unstubAllGlobals());

describe('importing rules from a file', () => {
  it('says what the file would do before anything is created', async () => {
    plan = {
      ...plan,
      rules: [
        item({ index: 0 }),
        item({
          index: 1,
          verdict: 'renamed',
          name: 'Legislation is US (imported)',
          note: 'The library already has a rule called Legislation is US, so this one comes in as it.',
        }),
        item({ index: 2, verdict: 'duplicate', note: 'It is already in the library.' }),
        item({ index: 3, verdict: 'unknown', note: 'Worker has no component called PersonAddress here.', reach: '' }),
      ],
    };
    open();
    await chooseFile();

    // A line per rule, each saying what it is.
    expect(await screen.findByText('New')).toBeInTheDocument();
    expect(screen.getByText('Name taken')).toBeInTheDocument();
    expect(screen.getByText('Already here')).toBeInTheDocument();
    expect(screen.getByText('Not in this catalog')).toBeInTheDocument();
    // And why, for the ones that are not simply new.
    expect(screen.getByText(/no component called PersonAddress/)).toBeInTheDocument();

    // Everything that can be imported is ticked, because "bring in this
    // file" is what somebody opening this came to do. The other two cannot
    // be, so they are offered no tick at all.
    expect(screen.getAllByRole('checkbox', { name: /^Import / })).toHaveLength(2);
    expect(screen.getByText('2 of 2 rules that can be imported')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import 2 rules' })).toBeEnabled();
  });

  it('sends what was ticked and nothing else', async () => {
    plan = {
      ...plan,
      rules: [
        item({ index: 0 }),
        item({ index: 1, rule: { ...PORTABLE, name: 'Another rule' }, name: 'Another rule' }),
      ],
    };
    const { onClose } = open();
    await chooseFile();

    await userEvent.click(await screen.findByRole('checkbox', { name: 'Import Legislation is US' }));
    await userEvent.click(screen.getByRole('button', { name: 'Import 1 rule' }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.name).toBe('Another rule');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('shows the whole of a rule, which is what is about to be created', async () => {
    plan = {
      ...plan,
      rules: [
        item({
          index: 0,
          rule: {
            ...PORTABLE,
            binds: [{ name: 'wanted', description: 'The legislation this project loads', kind: 'text', value: 'US' }],
            reason: '{PersonNumber} is loaded against {LegislationCode}',
          },
        }),
      ],
    };
    open();
    await chooseFile();

    // A file of one rule opens unfolded: there is nothing to scan past.
    expect(await screen.findByText(/SELECT line_number FROM "PersonName"/)).toBeInTheDocument();
    expect(screen.getByText('Flags the records loaded against the wrong legislation')).toBeInTheDocument();
    // The variable and the value it carries: a query arriving without its
    // values is a query nobody can run.
    expect(screen.getByText(':wanted')).toBeInTheDocument();
    expect(screen.getByText('US')).toBeInTheDocument();
    expect(screen.getByText('The legislation this project loads')).toBeInTheDocument();
    expect(screen.getByText(/is loaded against/)).toBeInTheDocument();
    expect(screen.getByText(/the record is left out of the load/)).toBeInTheDocument();
  });

  it('folds a longer file down to a list, and opens the rule asked for', async () => {
    plan = {
      ...plan,
      rules: [
        item({ index: 0 }),
        item({ index: 1, rule: { ...PORTABLE, name: 'Another rule' }, name: 'Another rule' }),
      ],
    };
    open();
    await chooseFile();

    // Twenty rules have to be scannable first, so nothing is open.
    expect(await screen.findByRole('button', { name: 'Show what Another rule holds' })).toBeInTheDocument();
    expect(screen.queryByText(/SELECT line_number/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Show what Another rule holds' }));
    expect(screen.getByText(/SELECT line_number/)).toBeInTheDocument();
  });

  it('says it imports as drafts, which is the one thing a file cannot carry', async () => {
    plan = { ...plan, rules: [item({ index: 0 })] };
    open();
    await chooseFile();
    expect(await screen.findByText(/arrive as drafts of yours/)).toBeInTheDocument();
  });

  it('shows what is wrong with a file beside the file, not as a toast that goes', async () => {
    refusal = 'That file is in charlie.rules/9 and this console reads charlie.rules/1.';
    open();
    await chooseFile();
    expect(await screen.findByRole('alert')).toHaveTextContent('charlie.rules/9');
    // Nothing to import, so nothing is offered.
    expect(screen.getByRole('button', { name: 'Import rules' })).toBeDisabled();
  });

  it('reports what the import itself could not create rather than closing over it', async () => {
    // The preview is advice: the catalog and the library can both have moved
    // between reading the file and importing from it.
    plan = { ...plan, rules: [item({ index: 0 })] };
    skipped = [{ name: 'Legislation is US', reason: 'Worker has no component called PersonName here.' }];
    const { onClose } = open();
    await chooseFile();
    await userEvent.click(await screen.findByRole('button', { name: 'Import 1 rule' }));

    expect(await screen.findByText(/was not imported/)).toBeInTheDocument();
    expect(screen.getByText(/no component called PersonName/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
