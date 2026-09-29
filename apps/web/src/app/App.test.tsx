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
      status: 'Connected',
      checkedAt: null,
      checkDetail: '',
      checkedBy: '',
      miscSetup: null,
      miscSummary: '',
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
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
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
    await screen.findByRole('heading', { name: 'Dashboard' });
    expect(router.state.location.pathname).toBe('/dashboard');
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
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
