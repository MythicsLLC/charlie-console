/* The Lookup values popup, and the search box that used to take itself away.
 *
 * A search that matched nothing came back from the server with a null
 * `loadedAt`, because freshness was read from the searched rows rather than
 * from the lookup. The popup reads a null `loadedAt` as "this pod has never
 * run the lookup report" - and that is the one state it draws no search box
 * in. So typing a word that matched nothing, or a typo on the way to one,
 * removed the box mid-word along with any way to correct it: the only way
 * back was to close the popup and open it again.
 *
 * The server now scopes freshness to the lookup (`pod_attributes.values`),
 * and the box stays while there is a search to undo.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { LookupDialog } from './LookupDialog';
import type { Attribute, LookupValues } from '../../api/journey';

const ATTR: Attribute = {
  id: 7,
  name: 'LegislationCode',
  dataType: 'VARCHAR',
  required: false,
  key: false,
  included: true,
  column: '',
  flexfield: false,
  sourceColumn: '',
  declaredType: '' as const,
  removed: false,
  lookup: 'HCM_LEGISLATION',
  lookups: ['HCM_LEGISLATION'],
  lookupSource: 'component',
  transformation: '',
  instanceDataType: '',
  instanceDataTypes: [],
  dataTypeAmbiguous: false,
  instanceRequired: null,
  userKeyNames: [],
  helperText: '',
  instanceLoadedAt: null,
  overridden: false,
};

const LOADED = '2026-11-30T09:00:00Z';

const VALUES = [
  { codeName: 'HCM_LEGISLATION', value: 'US', meaning: 'United States', enabledFlag: 'Y', effectiveDate: '' },
  { codeName: 'HCM_LEGISLATION', value: 'GB', meaning: 'United Kingdom', enabledFlag: 'Y', effectiveDate: '' },
];

/** What the server answers for a search, the way it answers it now: the
 *  lookup's freshness whether or not the search found anything. */
function answer(q: string): LookupValues {
  const hit = VALUES.filter((v) => (v.value + v.meaning).toLowerCase().includes(q.toLowerCase()));
  return {
    values: hit,
    total: hit.length,
    page: 1,
    pageSize: 25,
    lookups: ['HCM_LEGISLATION'],
    podName: 'HCM-TEST',
    loadedAt: LOADED,
  };
}

let asked: string[] = [];
/** Searches to hold open rather than answer, so "in flight" is a state the
 *  test can look at instead of a moment it has to catch. */
let hold: ((body: LookupValues) => void) | null = null;
/** Set to answer the way the server used to: freshness from the searched
 *  rows, so a search that found nothing looked like an unloaded report. */
let freshnessFromSearch = false;
/** Set false for a pod that has never run the lookup report at all. */
let everLoaded = true;

function fakeApi(input: string | URL | Request): Promise<Response> {
  const url = String(input);
  const q = new URL(url, 'http://x').searchParams.get('q') ?? '';
  asked.push(q);
  const body = answer(q);
  if (freshnessFromSearch && body.total === 0) body.loadedAt = null;
  if (!everLoaded) {
    body.values = [];
    body.total = 0;
    body.loadedAt = null;
  }
  const send = (ready: LookupValues) =>
    new Response(JSON.stringify(ready), { status: 200, headers: { 'content-type': 'application/json' } });
  if (hold && q !== '') {
    const release = hold;
    hold = null;
    return new Promise<Response>((resolve) => {
      release(body);
      inFlight = () => resolve(send(body));
    });
  }
  return Promise.resolve(send(body));
}

/** Lets the held search finish. */
let inFlight: (() => void) | null = null;

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LookupDialog workspaceId={1} componentId={11} attr={ATTR} onClose={() => {}} />
    </QueryClientProvider>,
  );
}

const box = () => screen.getByLabelText('Search the values of LegislationCode');

beforeEach(() => {
  asked = [];
  freshnessFromSearch = false;
  everLoaded = true;
  hold = null;
  inFlight = null;
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('searches on what is typed', async () => {
  show();
  await waitFor(() => expect(screen.getByText('United States')).toBeInTheDocument());

  await userEvent.type(box(), 'united king');
  /* Both ends of it, and both waited for: a prefix of the word can land
     first, because typing in jsdom is slower than the pause between letters
     that the debounce coalesces. What is asserted is where it settles. */
  await waitFor(() => expect(screen.getByText('United Kingdom')).toBeInTheDocument());
  await waitFor(() => expect(screen.queryByText('United States')).not.toBeInTheDocument());
  expect(asked.at(-1)).toBe('united king');
});

it('keeps the search box when the search matches nothing, so the search can be undone', async () => {
  show();
  await waitFor(() => expect(screen.getByText('United States')).toBeInTheDocument());

  await userEvent.type(box(), 'nowhere');
  await waitFor(() => expect(screen.getByText('No value matches “nowhere”.')).toBeInTheDocument());

  // The box is still here, still holding what was typed, and says the report
  // ran rather than claiming the pod never loaded it.
  expect(box()).toHaveValue('nowhere');
  expect(screen.queryByText(/has not loaded the lookup report/)).not.toBeInTheDocument();

  await userEvent.clear(box());
  await waitFor(() => expect(screen.getByText('United States')).toBeInTheDocument());
});

it('clears the search in one press', async () => {
  show();
  await waitFor(() => expect(screen.getByText('United States')).toBeInTheDocument());

  await userEvent.type(box(), 'nowhere');
  await waitFor(() => expect(screen.getByText(/No value matches/)).toBeInTheDocument());

  await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
  await waitFor(() => expect(screen.getByText('United States')).toBeInTheDocument());
  expect(box()).toHaveValue('');
});

it('holds the rows on screen while the next answer is in flight', async () => {
  show();
  await waitFor(() => expect(screen.getByText('United States')).toBeInTheDocument());
  expect(within(screen.getByRole('table')).getAllByText(/United/).length).toBe(2);

  /* The next search is held open, so what the popup looks like mid-search is
     a state to assert rather than a moment to catch. */
  const reached = new Promise<void>((resolve) => {
    hold = () => resolve();
  });
  await userEvent.type(box(), 'united king');
  await reached;

  /* Every keystroke is its own query key, so without `keepPreviousData` the
     rows unmount the moment one is pending: the table goes, "Loading values…"
     takes the popup over, and an analyst watching the list loses it on every
     letter. The previous page stays, dimmed, until the new one lands. */
  await waitFor(() => expect(screen.getByText('Searching…')).toBeInTheDocument());
  expect(screen.getByRole('table')).toBeInTheDocument();
  expect(screen.getByText('United States')).toBeInTheDocument();
  expect(screen.queryByText('Loading values…')).not.toBeInTheDocument();

  inFlight?.();
  await waitFor(() => expect(screen.getByText('United Kingdom')).toBeInTheDocument());
  await waitFor(() => expect(screen.queryByText('Searching…')).not.toBeInTheDocument());
});

it('does not tell an analyst to go and run a report that has already run', async () => {
  /* The shape an instance still running the old API answers with: freshness
     read from the searched rows, so every miss comes back with a null
     loadedAt. The popup must not turn that into "the pod has not loaded the
     lookup report" - the rows this search did not match are proof it ran. */
  freshnessFromSearch = true;
  show();
  await waitFor(() => expect(screen.getByText('United States')).toBeInTheDocument());

  await userEvent.type(box(), 'nowhere');
  await waitFor(() => expect(screen.getByText('No value matches “nowhere”.')).toBeInTheDocument());
  expect(screen.queryByText(/has not loaded the lookup report/)).not.toBeInTheDocument();
  expect(box()).toHaveValue('nowhere');

  await userEvent.clear(box());
  await waitFor(() => expect(screen.getByText('United States')).toBeInTheDocument());
});

it('still says so when the pod really has not run the report', async () => {
  // With nothing searched for, a null loadedAt means what it says, and that
  // is the one thing the analyst can act on.
  everLoaded = false;
  show();
  await waitFor(() => expect(screen.getByText(/has not loaded the lookup report/)).toBeInTheDocument());
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});
