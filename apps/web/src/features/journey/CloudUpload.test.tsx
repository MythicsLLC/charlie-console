/* Upload to Cloud, the one thing in the console that writes into a
 * customer's Oracle HCM. It is in place on the business object's screen: the
 * button on the card starts the push, the panel under the cards shows it.
 *
 * Every reason a push may not start is decided on the server (`/api/uploads/
 * gate`): the feature flags, the pod's password and last Test, a stale .dat,
 * a push already running. Its job is to carry that sentence to the button
 * and to not push when it has one - so that is what is tested here, rather
 * than any opinion of its own about what is allowed. */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PushActions, PushPanel, StatusPanel } from './CloudUpload';
import { usePushState } from './usePush';
import type { BusinessObject, Pod } from '../../api/core';
import type { DatFile } from '../../api/journey';
import { MESSAGE_PAGE, type Archive, type LoadMessage, type LoadMessages, type Upload } from '../../api/uploads';

const BO: BusinessObject = { id: 7, name: 'Worker', components: [] };

const POD: Pod = {
  id: 3,
  name: 'Acme DEV',
  customer: 'Acme',
  env: 'Development',
  baseUrl: 'https://acme-dev.oraclecloud.com',
  serviceAccount: 'HDL_USER',
  secretSet: true,
  secretSetAt: null,
  secretSetBy: '',
  moduleIds: [],
  moduleNames: [],
  reportIds: [],
  status: 'Connected',
  checkedAt: null,
  checkDetail: '',
  checkedBy: '',
  workspaceCount: 1,
  canLoad: true,
};

const DAT: DatFile = {
  id: 11,
  fileName: 'Worker.dat',
  size: 18_000,
  sha256: 'f'.repeat(64),
  records: 72,
  components: [{ id: 1, name: 'Worker', rows: 72, excluded: 0 }],
  skipped: [],
  createdBy: 'user',
  createdAt: new Date().toISOString(),
  outOfDate: false,
  staleComponents: [],
};

const RUNNING: Upload = {
  id: 90,
  workspaceId: 1,
  workspaceName: 'Acme go-live',
  businessObjectId: BO.id,
  businessObject: BO.name,
  module: 'Core HR',
  podId: POD.id,
  podName: POD.name,
  fileName: DAT.fileName,
  status: 'In progress',
  phase: 'import',
  fileAction: 'IMPORT_AND_LOAD',
  canLoad: false,
  steps: [{ key: 'ucm', label: 'Upload to UCM', state: 'done', finishedAt: null, detail: '' }],
  counts: { records: 72, imported: 40, loaded: 0, errors: 0 },
  contentId: 'UCMFA00123',
  requestId: '',
  error: '',
  startedBy: 'user',
  startedAt: new Date().toISOString(),
  finishedAt: null,
  durationSeconds: null,
  canCancel: false,
  archive: null,
};

/** An earlier, finished push, for the history list and for what happens to
 *  the one being shown when another business object is opened. */
const OLDER: Upload = { ...RUNNING, id: 88, status: 'Succeeded', phase: 'done', canCancel: false };

/** An import-only push that is through: the file is in the pod's staging
 *  tables, Oracle has said what it makes of every line of it, and nothing has
 *  reached the customer's records. `canLoad` is the server's answer, and the
 *  only thing the panel reads to decide whether to offer the load. */
const IMPORTED: Upload = {
  ...RUNNING,
  id: 91,
  status: 'Succeeded',
  phase: 'Import',
  fileAction: 'IMPORT_ONLY',
  canLoad: true,
  requestId: '300100200300',
  counts: { records: 72, imported: 72, loaded: 0, errors: 0 },
  finishedAt: new Date().toISOString(),
  durationSeconds: 31,
};

/** The three files a finished load keeps. The workspace's own copy of the
 *  customer's records is cleared when a load finishes, so after this push
 *  these are the only way back to what was sent - which is why the workspace
 *  offers them rather than only pointing at Audit. */
const KEPT: Archive = {
  parts: [
    {
      kind: 'source',
      label: 'The workbook that came in',
      fileName: 'Worker.xlsx',
      size: 20_480,
      sha256: 'a'.repeat(64),
      detail: '72 records',
      available: true,
    },
    {
      kind: 'dat',
      label: 'The file that went out',
      fileName: 'Worker.dat',
      size: 18_000,
      sha256: 'b'.repeat(64),
      detail: '',
      available: true,
    },
    {
      kind: 'report',
      label: "Oracle's error report",
      fileName: '',
      size: 0,
      sha256: '',
      detail: 'Oracle returned none',
      available: false,
    },
  ],
  wipedAt: new Date().toISOString(),
  wipedRows: 72,
};

/** A push with every step through: nothing is left to happen to it, and what
 *  it kept is now the whole of it. */
const LANDED: Upload = {
  ...RUNNING,
  id: 92,
  status: 'Succeeded',
  phase: 'done',
  counts: { records: 72, imported: 72, loaded: 72, errors: 0 },
  finishedAt: new Date().toISOString(),
  durationSeconds: 770,
  archive: KEPT,
};

/** The same push mid-flight: the archive row exists, but the load is still
 *  writing into it. */
const MID: Upload = {
  ...LANDED,
  id: 93,
  status: 'In progress',
  finishedAt: null,
  durationSeconds: null,
  steps: [
    { key: 'ucm', label: 'Upload to UCM', state: 'done', finishedAt: null, detail: '' },
    { key: 'load', label: 'Load', state: 'running', finishedAt: null, detail: '' },
  ],
};

/** What the server is answering in this test: the gate's verdict, and the
 *  pushes this business object already has. */
let reason: string | null = null;
let history: Upload[] = [];
/** Every write the dialog made, so a test can say what it sent - and, when it
 *  is blocked, that it sent nothing at all. */
let sent: Array<{ method: string; url: string; body: unknown }> = [];
/** What Oracle said about the load being shown, as the server pages it. */
let said: LoadMessage[] = [];

const messagePage = (url: string): LoadMessages => {
  const query = new URLSearchParams(url.split('?')[1] ?? '');
  const offset = Number(query.get('offset') ?? 0);
  const limit = Number(query.get('limit') ?? MESSAGE_PAGE);
  const wanted = query.get('errorsOnly') === 'true' ? said.filter((m) => m.severity === 'error') : said;
  return {
    items: wanted.slice(offset, offset + limit),
    total: said.length,
    errors: said.filter((m) => m.severity === 'error').length,
    warnings: said.filter((m) => m.severity === 'warning').length,
    offset,
    truncated: false,
  };
};

function fakeApi(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  const method = init?.method ?? 'GET';
  if (method !== 'GET') sent.push({ method, url, body: JSON.parse(String(init?.body ?? 'null')) });
  const body = url.includes('/api/uploads/gate')
    ? { blockedReason: reason }
    : url.includes('/messages')
      ? messagePage(url)
      : method === 'POST'
        ? RUNNING
        : /\/api\/uploads\/\d+$/.test(url)
          ? (history.find((u) => u.id === Number(url.split('/').pop())) ?? history[0])
          : history;
  return Promise.resolve(
    new Response(JSON.stringify(body ?? null), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
}

/* The two halves as the business-object screen puts them on the page: the
 * card's buttons and the panel below, off one `usePushState`. */
function Screen({ dat, boId = BO.id }: { dat: DatFile | null; boId?: number }) {
  const push = usePushState(1, boId);
  return (
    <>
      <div className="bo-card-actions">
        <PushActions push={push} />
        {/* The history list lives further down the panel; this is the same
            choice, made where a test can reach it. */}
        <button type="button" onClick={() => push.pick(OLDER.id)}>
          pick the older push
        </button>
        <span data-testid="shown">{String(push.shownId)}</span>
      </div>
      <PushPanel push={push} bo={{ ...BO, id: boId }} pod={POD} dat={dat} />
    </>
  );
}

/* The same panel as the Audit dialog draws it: `messages` and `archive` left
   at their defaults, so the load's own account is in it. The workspace keeps
   the archive and passes messages={false}. */
function showRecord(upload: Upload) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <StatusPanel upload={upload} />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

function show(dat: DatFile | null = DAT) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <Screen dat={dat} />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

/* The one way the card sends a file: an import the pod stages and stops at.
   The load is a second press, made after somebody has read what the import
   said. The button says what is going on while the file is in flight. */
const startButton = () => screen.getByRole('button', { name: /Import only|Uploading/ });

beforeEach(() => {
  reason = null;
  history = [];
  sent = [];
  said = [];
  vi.stubGlobal('fetch', vi.fn(fakeApi));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('starting a push', () => {
  it('shows the file waiting to go without anything being opened first', async () => {
    show();
    // No dialog, no "open" step: the panel is on the page with the cards.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByText('Worker.dat')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Upload to Cloud · Worker → Acme DEV/ })).toBeInTheDocument();
  });

  it('says why there is nothing to push when no .dat has been generated', async () => {
    show(null);
    expect(
      await screen.findByText('No DAT file waiting. Generate HDL on the Create DAT file card first.'),
    ).toBeInTheDocument();
  });

  it('sends the waiting file once the server allows it', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(startButton()).toBeEnabled());
    await user.click(startButton());

    await waitFor(() => expect(sent).toHaveLength(1));
    const [only] = sent;
    if (!only) throw new Error('the card sent nothing');
    expect(only.method).toBe('POST');
    expect(only.url).toContain('/api/uploads');
    // The pod stages the file and stops. Nothing of the customer's changes
    // until somebody presses the load below, against the data set this made.
    expect(only.body).toEqual({ workspaceId: 1, businessObjectId: BO.id, fileAction: 'IMPORT_ONLY' });
  });

  it('offers no way to load a file in the same press that sends it', async () => {
    show();
    await waitFor(() => expect(startButton()).toBeEnabled());
    expect(screen.queryByRole('button', { name: /Import and load/ })).not.toBeInTheDocument();
    expect(sent).toHaveLength(0);
  });

  it('refuses with the gate the server named, and pushes nothing', async () => {
    const user = userEvent.setup();
    reason = 'Pushing to a Production pod is turned off (HDL_PUSH_TO_PRODUCTION): Acme PROD';
    show();

    // The sentence is the server's, shown as it was given: a gate is about
    // reaching the pod at all, and an import reaches it as a load does.
    await waitFor(() => expect(startButton()).toHaveAttribute('title', reason));
    expect(startButton()).toBeDisabled();
    await user.click(startButton());
    expect(sent).toHaveLength(0);
  });

  it('offers to load a data set the pod imported and did not load', async () => {
    const user = userEvent.setup();
    history = [IMPORTED];
    show();

    const load = await screen.findByRole('button', { name: 'Load this data set' });
    expect(screen.getByRole('heading', { name: 'Imported, waiting to be loaded' })).toBeInTheDocument();
    await user.click(load);

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.method).toBe('POST');
    expect(sent[0]?.url).toContain(`/api/uploads/${IMPORTED.id}/load`);
    // Nothing is sent again: the pod has the file, and the load is asked for
    // against the data set it already made.
    expect(sent[0]?.body).toBeNull();
  });

  it('offers no load for a push that loaded its own file', async () => {
    history = [{ ...IMPORTED, fileAction: 'IMPORT_AND_LOAD', canLoad: false }];
    show();
    expect(await screen.findByText('Worker.dat')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load this data set' })).not.toBeInTheDocument();
  });

  it('will not start a second push while one is running', async () => {
    history = [RUNNING];
    show();

    await waitFor(() => expect(startButton()).toHaveAttribute('title', 'A push is running'));
    expect(startButton()).toBeDisabled();
    expect(startButton()).toHaveTextContent('Uploading…');
  });

  it('offers Cancel push while Oracle has not taken the data set', async () => {
    history = [{ ...RUNNING, canCancel: true }];
    show();
    expect(await screen.findByRole('button', { name: 'Cancel push' })).toBeInTheDocument();
  });

  it('shows the push that is running, and the ones before it', async () => {
    history = [RUNNING, OLDER];
    show();
    // The newest is the one shown; the earlier one is offered to switch to.
    expect(await screen.findByRole('heading', { name: /What's happening/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Earlier pushes' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /#88/ })).toBeInTheDocument();
  });

  it('stops offering Cancel once the data set is submitted', async () => {
    // The load is Oracle's from here; no REST call is invented to stop it.
    history = [{ ...RUNNING, canCancel: false, requestId: '300000123' }];
    show();
    await waitFor(() => expect(startButton()).toHaveAttribute('title', 'A push is running'));
    expect(screen.queryByRole('button', { name: 'Cancel push' })).not.toBeInTheDocument();
  });
});

describe('what Oracle said, on Audit', () => {
  const message = (line: number, severity: LoadMessage['severity'], text: string): LoadMessage => ({
    id: line,
    line,
    datFile: 'Worker.dat',
    businessObject: 'Worker',
    process: 'LOAD',
    userKey: `1000${line}`,
    sourceSystemOwner: 'LEGACY',
    sourceSystemId: `P1000${line}`,
    kind: severity === 'error' ? 'ERROR' : severity === 'warning' ? 'WARNING' : 'INFORMATION',
    severity,
    text,
    details: '',
  });

  const DONE: Upload = { ...RUNNING, status: 'Completed with errors', finishedAt: new Date().toISOString() };

  it('shows the messages a finished load brought back, so nobody opens Excel', async () => {
    said = [message(2, 'error', 'No legal employer exists for the date supplied.'), message(3, 'warning', 'Replaced.')];
    showRecord(DONE);

    expect(await screen.findByRole('heading', { name: /What Oracle said/ })).toBeInTheDocument();
    expect(screen.getByText('No legal employer exists for the date supplied.')).toBeInTheDocument();
    expect(screen.getByText('1 error')).toBeInTheDocument();
    expect(screen.getByText('1 warning')).toBeInTheDocument();
  });

  it('filters down to the errors without changing what it says the load held', async () => {
    const user = userEvent.setup();
    said = [message(2, 'error', 'Bad.'), message(3, 'warning', 'Odd.')];
    showRecord(DONE);

    await user.click(await screen.findByRole('button', { name: 'Errors only' }));
    await waitFor(() => expect(screen.queryByText('Odd.')).not.toBeInTheDocument());
    expect(screen.getByText('Bad.')).toBeInTheDocument();
    // The tallies are the load's, not the page's.
    expect(screen.getByText('1 warning')).toBeInTheDocument();
  });

  it('says nothing at all for a load that brought none back', async () => {
    // A load from before the messages were kept, or one Oracle was happy
    // with. An empty table would read as Oracle having been silent.
    said = [];
    showRecord(DONE);

    await waitFor(() => expect(screen.getByText('Worker.dat')).toBeInTheDocument());
    expect(screen.queryByRole('heading', { name: /What Oracle said/ })).not.toBeInTheDocument();
  });

  it('does not ask while the push is still running', async () => {
    said = [message(2, 'error', 'Bad.')];
    showRecord(RUNNING);

    await waitFor(() => expect(screen.getByText('Worker.dat')).toBeInTheDocument());
    expect(screen.queryByRole('heading', { name: /What Oracle said/ })).not.toBeInTheDocument();
  });

  it('is not in the workspace, which sends people here for it', async () => {
    /* A workspace is where the next load is prepared. The account of a load
       that already happened belongs on Audit, and the panel under the cards
       carries the link rather than the table. */
    history = [DONE];
    said = [message(2, 'error', 'No legal employer exists for the date supplied.')];
    show();

    // Wait for the panel itself, not only for the file waiting above it.
    expect(await screen.findByRole('heading', { name: /What's happening/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /What Oracle said/ })).not.toBeInTheDocument();
    expect(screen.queryByText('No legal employer exists for the date supplied.')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'What this load kept' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Audit' })).toHaveAttribute('href', `/audit?upload=${DONE.id}`);
  });

  it('still shows what is happening, which is the thing a workspace is watching', async () => {
    history = [RUNNING];
    show();
    expect(await screen.findByRole('heading', { name: /What's happening/ })).toBeInTheDocument();
  });
});

/* The other half of what a load leaves behind. Oracle's messages stay on
 * Audit; the files do not, because when a load finishes the workspace's copy
 * of the customer's records is cleared and these are all that is left of
 * what was sent. Somebody watching the push through is the person who wants
 * them, and they are standing here when it lands. */
describe('what the load kept, under the push itself', () => {
  it('offers the files once every step is through', async () => {
    history = [LANDED];
    show();

    expect(await screen.findByRole('heading', { name: 'What this load kept' })).toBeInTheDocument();
    expect(screen.getByText('Worker.xlsx')).toBeInTheDocument();
    const downloads = screen.getAllByRole('link', { name: 'Download' });
    // Two of the three are there; Oracle returned no report, and a file that
    // was never written is listed without a button rather than hidden.
    expect(downloads).toHaveLength(2);
    expect(downloads[0]).toHaveAttribute('href', `/api/uploads/${LANDED.id}/archive/source`);
    expect(screen.getByText("Oracle's error report")).toBeInTheDocument();
  });

  it('says what happened to the workspace copy of the records', async () => {
    history = [LANDED];
    show();
    expect(await screen.findByText(/was cleared/)).toHaveTextContent('72 rows');
  });

  it('holds them back while the push is still running', async () => {
    // The load is still writing into the archive. Download buttons over a
    // file half-made are worse than no buttons at all.
    history = [MID];
    show();
    expect(await screen.findByRole('heading', { name: /What's happening/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'What this load kept' })).not.toBeInTheDocument();
    expect(screen.getByText(/and the files this load kept/)).toBeInTheDocument();
  });

  it('takes the meters and the step list away with the push that is over', async () => {
    // The thing a workspace is for is the next load. A finished push's green
    // ticks and last night's clock, sitting above the file waiting to go,
    // make a workspace where nothing is happening read as one that is busy.
    history = [LANDED];
    show();

    expect(await screen.findByRole('heading', { name: 'What this load kept' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /What's happening/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Imported')).not.toBeInTheDocument();
    expect(screen.queryByText('Content ID')).not.toBeInTheDocument();
  });

  it('keeps them for a push that went wrong, which nobody has read yet', async () => {
    // Taking this one off the screen would leave nothing at all saying the
    // last push failed.
    history = [{ ...LANDED, status: 'Failed', archive: null }];
    show();

    expect(await screen.findByRole('heading', { name: /What's happening/ })).toBeInTheDocument();
    expect(screen.getByText('Content ID')).toBeInTheDocument();
  });

  it('keeps them for a load Oracle refused records from', async () => {
    history = [{ ...LANDED, status: 'Completed with errors', counts: { ...LANDED.counts, loaded: 70, errors: 2 } }];
    show();

    expect(await screen.findByRole('heading', { name: /What's happening/ })).toBeInTheDocument();
    // And the files are still underneath it: every step is through.
    expect(screen.getByRole('heading', { name: 'What this load kept' })).toBeInTheDocument();
  });

  it('brings no error table with it', async () => {
    // The whole reason the messages were moved to Audit. Showing the files
    // here does not bring back the table they were taken out with.
    history = [LANDED];
    said = [
      {
        id: 2,
        line: 2,
        datFile: 'Worker.dat',
        businessObject: 'Worker',
        process: 'LOAD',
        userKey: '10002',
        sourceSystemOwner: 'LEGACY',
        sourceSystemId: 'P10002',
        kind: 'ERROR',
        severity: 'error',
        text: 'No legal employer exists for the date supplied.',
        details: '',
      },
    ];
    show();

    expect(await screen.findByRole('heading', { name: 'What this load kept' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /What Oracle said/ })).not.toBeInTheDocument();
    expect(screen.queryByText('No legal employer exists for the date supplied.')).not.toBeInTheDocument();
    // And the line below says only what is still somewhere else.
    expect(screen.getByText(/What Oracle said about each record is on/)).toBeInTheDocument();
  });
});

/* A push belongs to the business object that pushed it. The panel lets an
 * older one be picked out of the history, and that choice is about this
 * business object alone - opening another one used to leave the old push on
 * screen under the new one's heading, because the id was still being held
 * and the panel fetches whatever id it has. */
describe('opening another business object', () => {
  it('forgets the push that was picked out of this one’s history', async () => {
    const user = userEvent.setup();
    history = [RUNNING, OLDER];
    const view = show();
    await user.click(await screen.findByRole('button', { name: 'pick the older push' }));
    await waitFor(() => expect(screen.getByTestId('shown')).toHaveTextContent(String(OLDER.id)));

    view.rerender(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <ToastProvider>
            <Screen dat={DAT} boId={BO.id + 1} />
          </ToastProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );

    // Back to the newest push of whatever is open now, not the one that was
    // picked out of the business object that was open before.
    await waitFor(() => expect(screen.getByTestId('shown')).toHaveTextContent(String(RUNNING.id)));
  });
});
