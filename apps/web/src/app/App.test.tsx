/* The shell end to end in jsdom, against a fake API. */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Me, Role } from '../api/auth';
import { routes } from './routes';

const USERS: Record<string, Me> = {
  admin: { id: 1, username: 'admin', displayName: 'admin', role: 'admin', theme: null, csrfToken: 'csrf-a' },
  user: { id: 2, username: 'user', displayName: 'user', role: 'analyst', theme: null, csrfToken: 'csrf-u' },
  'acme.customer': {
    id: 5,
    username: 'acme.customer',
    displayName: 'acme.customer',
    role: 'customer',
    theme: null,
    csrfToken: 'csrf-c',
  },
};

const CALL = {
  uploadId: 12,
  latencyMs: 180,
  fileName: 'Worker.dat',
  podName: 'ACME-UAT',
  businessObject: 'Worker',
  workspaceName: 'ACME UAT Migration',
};

const PUSH = {
  workspaceId: 1,
  workspaceName: 'ACME UAT Migration',
  businessObjectId: 1,
  businessObject: 'Worker',
  module: 'Core HR',
  podId: 2,
  podName: 'ACME-UAT',
  fileName: 'Worker.dat',
  phase: 'Load',
  steps: [],
  counts: { records: 5, imported: 5, loaded: 5, errors: 0 },
  contentId: 'UCMFA00001',
  requestId: '300101',
  error: '',
  startedBy: 'admin',
  startedAt: '2026-09-29T09:00:00Z',
  finishedAt: '2026-09-29T09:00:22Z',
  durationSeconds: 22,
  canCancel: false,
};

const FIXTURES: Record<string, unknown> = {
  '/api/logs': [
    {
      ...CALL,
      id: 2,
      method: 'GET',
      path: '/hcmRestApi/resources/11.13.18.05/dataLoadDataSets/300101',
      status: 502,
      summary: '502 from the pod',
      at: '2026-09-29T09:00:10Z',
    },
    {
      ...CALL,
      id: 1,
      method: 'POST',
      path: '/hcmRestApi/resources/11.13.18.05/dataLoadDataSets/action/uploadFile',
      status: 200,
      summary: 'ContentId UCMFA00001',
      at: '2026-09-29T09:00:00Z',
    },
  ],
  '/api/workspaces': [
    {
      id: 1,
      name: 'ACME UAT Migration',
      podId: 2,
      componentIds: [1, 2],
      memberIds: [2],
      ruleCount: 1,
      rulesByComponent: { '1': 1 },
      createdAt: '2026-09-01T00:00:00Z',
    },
  ],
  '/api/pods': [
    {
      id: 2,
      name: 'ACME-UAT',
      customer: 'ACME Corporation',
      env: 'UAT',
      baseUrl: 'https://acme-uat.fa.oraclecloud.com',
      serviceAccount: 'SVC_HDL_UAT',
      secretSet: false,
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
    },
  ],
  '/api/users': [
    {
      id: 1,
      username: 'admin',
      displayName: 'admin',
      email: 'admin@charlie.local',
      role: 'admin',
      active: true,
      ssoLinked: false,
      workspaceIds: [],
      loadPodIds: [],
      customerPodIds: [],
    },
  ],
  '/api/catalog': [],
  '/api/rules': [],
  '/api/overview': {
    workspaces: 1,
    pods: 1,
    podsWithoutCredentials: 0,
    rules: 0,
    rulesUnused: 0,
    rulesAwaitingApproval: 0,
    runs: 0,
  },
  '/api/reports': [
    {
      id: 1,
      name: 'Lookup Codes Extract',
      catalogPath: '/Custom/Charlie/Lookups/Lookup Codes Extract.xdo',
      category: 'lookup',
      attributeFormat: 'csv',
      tableName: 'ref_lookup',
      columns: [
        { name: 'lookup_type', type: 'varchar(60)', source: 'LOOKUP_TYPE' },
        { name: 'lookup_code', type: 'varchar(60)', source: 'LOOKUP_CODE' },
      ],
      columnsAt: '2026-09-29T09:30:00Z',
      params: { P_ACTIVE: 'Y', P_BG: 'Global' },
      createdBy: 'admin',
      createdAt: '2026-09-29T09:00:00Z',
    },
    {
      id: 2,
      name: 'Worker Delta Extract',
      catalogPath: '/Custom/Charlie/HDL Validation/Worker Delta Extract.xdo',
      category: 'validation',
      attributeFormat: 'xlsx',
      tableName: 'ref_legislation',
      columns: [],
      columnsAt: null,
      params: {},
      createdBy: 'admin',
      createdAt: '2026-09-28T09:00:00Z',
    },
    {
      id: 3,
      name: 'HDL BO lookups against setups',
      catalogPath: '/Custom/Human Capital Management/HDL_BO_LKP_VS_SETUPS.xdo',
      category: 'validation',
      attributeFormat: 'xlsx',
      tableName: 'rpt_hdl_bo_lookups_against_setups',
      columns: [{ name: 'business_object', type: 'varchar(30)', source: 'Business Object' }],
      columnsAt: '2026-09-27T09:30:00Z',
      params: {},
      createdBy: 'admin',
      createdAt: '2026-09-27T09:00:00Z',
    },
  ],
  '/api/uploads': [
    { ...PUSH, id: 12, status: 'Completed with errors', counts: { records: 5, imported: 5, loaded: 3, errors: 2 } },
    { ...PUSH, id: 11, status: 'Succeeded', startedBy: 'john.doe', startedAt: '2026-09-28T09:00:00Z', requestId: '' },
  ],
  '/api/dashboard': {
    pods: [
      {
        id: 2,
        name: 'ACME-UAT',
        customer: 'ACME Corporation',
        env: 'UAT',
        pushes: 2,
        succeeded: 1,
        withErrors: 1,
        failed: 0,
        running: 0,
        lastPushAt: '2026-09-29T09:00:00Z',
      },
    ],
    uploads: [
      { ...PUSH, id: 12, status: 'Completed with errors', counts: { records: 5, imported: 5, loaded: 3, errors: 2 } },
      { ...PUSH, id: 11, status: 'Succeeded', startedBy: 'john.doe', startedAt: '2026-09-28T09:00:00Z' },
    ],
  },
};

let session: Me | null;
let calls: Array<{ method: string; path: string; headers: Record<string, string>; body: unknown }>;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function fakeApi(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const path = String(input);
  const method = init?.method ?? 'GET';
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ method, path, headers, body });

  if (path === '/api/me') return Promise.resolve(session ? json(session) : json({ detail: 'Sign in' }, 401));
  if (path === '/api/auth/config') {
    const devUsers = Object.values(USERS).map(({ username, displayName, role }) => ({ username, displayName, role }));
    return Promise.resolve(json({ mode: 'dev', devUsers }));
  }
  if (path === '/api/auth/dev-login') {
    session = USERS[(body as { username: string }).username] ?? null;
    return Promise.resolve(session ? json(session) : json({ detail: 'Unknown' }, 401));
  }
  if (path === '/api/auth/logout') {
    session = null;
    return Promise.resolve(new Response(null, { status: 204 }));
  }
  if (path === '/api/me/preferences') {
    if (session) session = { ...session, theme: (body as { theme: Me['theme'] }).theme };
    return Promise.resolve(json(body));
  }
  if (method === 'GET' && path in FIXTURES) return Promise.resolve(json(FIXTURES[path]));
  return Promise.resolve(json({ detail: 'Not found' }, 404));
}

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return router;
}

function signInAs(role: Role) {
  session = Object.values(USERS).find((u) => u.role === role) ?? null;
}

beforeEach(() => {
  session = null;
  calls = [];
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(fakeApi));
  // The OS asks for light, and for no motion: the dashboard's count-up holds
  // still. A query for `no-preference` is the same question asked the other
  // way round, so it has to come back false, or anything built inside a
  // `gsap.matchMedia` would run here with no layout to run against.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduced-motion') && !query.includes('no-preference'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  document.documentElement.removeAttribute('data-theme');
});

afterEach(() => vi.unstubAllGlobals());

describe('signing in', () => {
  it('sends a visitor without a session to the login page', async () => {
    const router = renderAt('/overview');
    await screen.findByRole('button', { name: 'Sign in' });
    expect(router.state.location.pathname).toBe('/login');
  });

  it('signs an analyst in and lands on their workspaces', async () => {
    const router = renderAt('/login');
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText('Account'), 'user');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByRole('heading', { name: 'My workspaces' });
    expect(router.state.location.pathname).toBe('/workspaces');
  });

  it('shows a visitor at / what the console is, rather than the sign-in form', async () => {
    const router = renderAt('/');
    expect(
      await screen.findByRole('heading', { level: 1, name: /Oracle HCM data, loaded right the first time/ }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    expect(screen.getAllByRole('link', { name: 'Sign in' })[0]).toHaveAttribute('href', '/login');
  });

  /* The front page is a document, not a ride: a stranger has to be able to
     skip the header, jump to a section, and open a question without a
     pointer. All three of those are markup rather than script, so they are
     worth a test that fails if somebody replaces them with a widget. */
  it('gives the front page a skip link, section anchors and answers that open', async () => {
    renderAt('/');
    expect(await screen.findByRole('link', { name: 'Skip to content' })).toHaveAttribute('href', '#main');
    expect(screen.getAllByRole('link', { name: 'How it works' })[0]).toHaveAttribute('href', '#how');
    const questions = screen.getAllByRole('group');
    expect(questions.length).toBeGreaterThanOrEqual(5);
    expect(questions[0]).toHaveAttribute('open');
  });

  it('sends a signed-in person at / to their own home page', async () => {
    signInAs('analyst');
    const router = renderAt('/');
    await screen.findByRole('heading', { name: 'My workspaces' });
    expect(router.state.location.pathname).toBe('/workspaces');
  });

  it('explains when SSO found no provisioned account', async () => {
    renderAt('/login?error=not_provisioned');
    expect(await screen.findByRole('alert')).toHaveTextContent('has not been given access');
  });
});

describe('the shell', () => {
  it('shows an administrator every group, with the active page marked', async () => {
    signInAs('admin');
    renderAt('/users');
    await screen.findByRole('heading', { name: 'Users' });
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('group', { name: 'Administration' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: /Users/ })).toHaveClass('active');
    expect(screen.getByText('Access is granted per workspace.')).toBeInTheDocument();
  });

  it('builds the breadcrumb from the route', async () => {
    signInAs('analyst');
    renderAt('/logs/42');
    const crumb = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(crumb).toHaveTextContent('Logs›Upload #42');
  });

  it('sends a role away from a page it may not open', async () => {
    signInAs('analyst');
    const router = renderAt('/hdl-library');
    await screen.findByRole('heading', { name: 'My workspaces' });
    expect(router.state.location.pathname).toBe('/workspaces');
    expect(screen.queryByRole('link', { name: /HDL Library/ })).not.toBeInTheDocument();
  });

  it('gives a customer only the dashboard, without group labels', async () => {
    signInAs('customer');
    const router = renderAt('/');
    await screen.findByRole('link', { name: /Dashboard/ });
    expect(router.state.location.pathname).toBe('/dashboard');
    expect(within(screen.getByRole('navigation', { name: 'Main' })).queryByRole('group')).not.toBeInTheDocument();
  });

  it('tells a customer how their loads went, in sentences', async () => {
    signInAs('customer');
    renderAt('/dashboard');
    // The page's heading is the verdict, not a title.
    await screen.findByRole('heading', {
      level: 1,
      name: '1 of your last 2 loads went in cleanly, and one needs a look.',
    });
    expect(screen.getByText(/^Good (morning|afternoon|evening), ACME Corporation$/)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: '50% of finished loads went in cleanly' })).toBeInTheDocument();

    const totals = within(screen.getByRole('region', { name: 'Totals' }));
    expect(totals.getByText('Records loaded').parentElement).toHaveTextContent('8');
    expect(totals.getByText('Records in error').parentElement).toHaveTextContent('2across 1 load');

    const pod = within(screen.getByRole('region', { name: 'Your pods' })).getByRole('button', { name: /ACME-UAT/ });
    expect(pod).toHaveTextContent('Needs attention');
    expect(pod).toHaveTextContent('Last load had record errors');

    const feed = within(screen.getByRole('list', { name: "What's been happening" }));
    expect(feed.getByRole('button', { name: /Worker\.dat landed in ACME-UAT with record errors/ })).toHaveTextContent(
      'Core HR › Worker · 3 loaded · 2 in error · by admin',
    );
    expect(screen.getByRole('list', { name: 'Your team' })).toHaveTextContent('john.doe1 load · 5 records');
    expect(screen.getByRole('link', { name: 'Export CSV' })).toHaveAttribute('href', '/api/audit/uploads.csv');
  });

  it('shows one pod only when its card is chosen', async () => {
    signInAs('customer');
    renderAt('/dashboard');
    const pod = within(await screen.findByRole('region', { name: 'Your pods' })).getByRole('button');
    await userEvent.click(pod);
    expect(pod).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Showing', { exact: false })).toHaveTextContent('Showing ACME-UAT only');
    expect(screen.getByRole('link', { name: 'Export CSV' })).toHaveAttribute('href', '/api/audit/uploads.csv?podId=2');
  });

  it('stores the theme on the server with the CSRF token', async () => {
    signInAs('admin');
    renderAt('/overview');
    await userEvent.click(await screen.findByRole('button', { name: 'Switch to dark theme' }));
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
    const put = calls.find((c) => c.path === '/api/me/preferences');
    expect(put?.method).toBe('PUT');
    expect(put?.headers['X-CSRF-Token']).toBe('csrf-a');
    expect(put?.body).toEqual({ theme: 'dark' });
    expect(screen.getByRole('button', { name: 'Switch to light theme' })).toBeInTheDocument();
  });

  it('collapses the sidebar', async () => {
    signInAs('admin');
    renderAt('/overview');
    await userEvent.click(await screen.findByRole('button', { name: 'Hide navigation' }));
    expect(document.querySelector('.shell')).toHaveClass('nav-collapsed');
    expect(screen.getByRole('button', { name: 'Show navigation' })).toBeInTheDocument();
  });

  it('goes where g says, and only after the letter that says where', async () => {
    signInAs('admin');
    const router = renderAt('/overview');
    await screen.findByRole('heading', { name: 'Overview' });

    // g on its own is a question, not a move.
    await userEvent.keyboard('g');
    expect(router.state.location.pathname).toBe('/overview');
    expect(screen.getByRole('note', { name: 'Go to a page' })).toHaveTextContent('Workspaces');

    await userEvent.keyboard('w');
    await waitFor(() => expect(router.state.location.pathname).toBe('/workspaces'));
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('keeps its own keys in capitals, where no page can mean them', async () => {
    signInAs('admin');
    renderAt('/overview');
    await screen.findByRole('heading', { name: 'Overview' });

    await userEvent.keyboard('N');
    expect(document.querySelector('.shell')).toHaveClass('nav-collapsed');
    await userEvent.keyboard('N');
    expect(document.querySelector('.shell')).not.toHaveClass('nav-collapsed');

    await userEvent.keyboard('T');
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
  });

  it('offers the whole keyboard from the sidebar, for anyone who never pressed ?', async () => {
    signInAs('admin');
    renderAt('/overview');
    await screen.findByRole('heading', { name: 'Overview' });

    await userEvent.click(screen.getByRole('button', { name: /Keyboard shortcuts/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });

    // What this page answers to right now, from the page itself.
    expect(sheet).toHaveTextContent('Open the newest run');
    // And what every other page answers to, for a page nobody is on.
    expect(sheet).toHaveTextContent('Search the rules');
    expect(sheet).toHaveTextContent('Upload the business object’s workbook');
    // With the two ways in that are not this button.
    expect(sheet).toHaveTextContent('Search the console');
    expect(sheet).toHaveTextContent('Go to a page');

    // It stays until it is closed - it is the one that can be read.
    await userEvent.keyboard('n');
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('signs out', async () => {
    signInAs('admin');
    const router = renderAt('/overview');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await screen.findByRole('button', { name: 'Sign in' });
    expect(router.state.location.pathname).toBe('/login');
    expect(calls.find((c) => c.path === '/api/auth/logout')?.headers['X-CSRF-Token']).toBe('csrf-a');
  });
});

describe('the Logs page', () => {
  it('lists every call with what the pod answered, and filters to errors', async () => {
    signInAs('analyst');
    renderAt('/logs');
    const table = await screen.findByRole('region', { name: 'Calls made to pods' });
    const rows = await within(table).findAllByRole('row');
    expect(rows).toHaveLength(3); // the header and two calls, newest first
    expect(rows[1]).toHaveTextContent('/dataLoadDataSets/300101');
    expect(rows[1]).toHaveTextContent('502');
    expect(rows[2]).toHaveTextContent('/dataLoadDataSets/action/uploadFile');
    expect(rows[2]).toHaveTextContent('ContentId UCMFA00001');
    expect(within(rows[2]!).getByText('200')).toHaveClass('is-ok');

    const errors = screen.getByRole('button', { name: /^Errors only/ });
    expect(errors).toHaveTextContent('1');
    await userEvent.click(errors);
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(within(table).getByText('502')).toHaveClass('is-bad');
  });
});

describe('the Report Library', () => {
  it('lists each report with its type, and narrows by category and by text', async () => {
    signInAs('analyst');
    renderAt('/reports');
    const table = await screen.findByRole('region', { name: 'Reports' });
    const rows = await within(table).findAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(rows[1]).toHaveTextContent('Lookup Codes Extract/Custom/Charlie/Lookups/Lookup Codes Extract.xdo');
    expect(within(rows[1]!).getByText('Common Lookup and ValueSets')).toHaveClass('rl-type', 'is-lookup');
    expect(rows[1]).toHaveTextContent('2P_ACTIVE=Y, P_BG=Global');
    expect(rows[1]).toHaveTextContent('CSV');
    expect(within(rows[2]!).getByText('Configuration')).toHaveClass('rl-type', 'is-validation');
    expect(rows[2]).toHaveTextContent('None');
    // Analysts read: no Try, Edit or Delete.
    expect(within(table).queryByRole('button')).not.toBeInTheDocument();

    const categories = within(screen.getByRole('group', { name: 'Category' }));
    expect(categories.getByRole('button', { name: 'All 3' })).toHaveAttribute('aria-pressed', 'true');
    expect(categories.getByRole('button', { name: 'Mandatory Fields 0' })).toBeInTheDocument();
    await userEvent.click(categories.getByRole('button', { name: 'Configuration 2' }));
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByText('Worker Delta Extract')).toBeInTheDocument();

    await userEvent.type(screen.getByRole('textbox', { name: 'Filter the reports' }), 'zzz');
    expect(within(table).getByText('No reports match that filter.')).toBeInTheDocument();
  });

  it('names the table each report fills, and how many columns it returned', async () => {
    signInAs('analyst');
    renderAt('/reports');
    const table = await screen.findByRole('region', { name: 'Reports' });
    // A report with columns of its own is given a table named after itself.
    const custom = within(table).getByRole('row', { name: /HDL BO lookups against setups/ });
    expect(within(custom).getByText('rpt_hdl_bo_lookups_against_setups')).toBeInTheDocument();
    expect(within(custom).getByText('1 column')).toBeInTheDocument();
    // One pointed at a built-in reference table fills that one instead.
    const lookups = within(table).getByRole('row', { name: /Lookup Codes Extract/ });
    expect(within(lookups).getByText('ref_lookup')).toBeInTheDocument();
    expect(within(lookups).getByText('2 columns')).toBeInTheDocument();
    // A report that has not run yet says so rather than showing a shape.
    const delta = within(table).getByRole('row', { name: /Worker Delta Extract/ });
    expect(within(delta).getByText('Not run yet')).toBeInTheDocument();
  });
});

describe('the Audit page', () => {
  it('counts the pushes and tells each one in a row', async () => {
    signInAs('analyst');
    renderAt('/audit');
    const table = await screen.findByRole('region', { name: 'Pushes' });
    const rows = await within(table).findAllByRole('row');
    expect(rows).toHaveLength(3); // the header and two pushes, newest first
    expect(rows[1]).toHaveTextContent('Worker.dat#12 · Request 300101');
    expect(rows[1]).toHaveTextContent('WorkerCore HR');
    expect(rows[1]).toHaveTextContent('22 s');
    expect(rows[1]).toHaveTextContent('Completed with errors3 loaded · 2 in error');

    for (const [title, value] of [
      ['Pushes', '2'],
      ['Succeeded', '1'],
      ['With errors', '1'],
      ['Failed', '0'],
    ] as const) {
      // A tile is a group named by its word, not a heading: four headings
      // that lead nowhere is not an outline (`ui/components.tsx`).
      expect(screen.getByRole('group', { name: title })).toHaveTextContent(title + value);
    }
    expect(screen.queryByRole('region', { name: 'Activity' })).not.toBeInTheDocument();
  });

  it('filters by status and by what is typed, and says when nothing is left', async () => {
    signInAs('analyst');
    renderAt('/audit');
    const table = await screen.findByRole('region', { name: 'Pushes' });
    await within(table).findByText('#12 · Request 300101');

    await userEvent.click(screen.getByRole('button', { name: 'Succeeded' }));
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(within(table).getByText('john.doe')).toBeInTheDocument();

    await userEvent.type(screen.getByRole('textbox', { name: 'Filter the pushes' }), 'payroll');
    expect(within(table).getByText('No uploads match that filter.')).toBeInTheDocument();

    await userEvent.clear(screen.getByRole('textbox', { name: 'Filter the pushes' }));
    await userEvent.click(screen.getByRole('button', { name: 'Failed' }));
    expect(within(table).getByText('No uploads with that status.')).toBeInTheDocument();
  });
});
