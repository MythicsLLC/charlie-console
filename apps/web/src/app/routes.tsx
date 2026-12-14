/* Route table. Every page route is generated from PAGES, and each is guarded
 * by the page's roles: a role that may not open a page is sent home. */

import { EmptyNote, Panel } from '@charlie/ui';
import type { ComponentType } from 'react';
import { Navigate, Outlet, useParams, type RouteObject } from 'react-router';

import { useMe, useSignedIn } from '../api/auth';
import { BootSplash } from '../lib/BootSplash';
import { AiPage } from '../pages/AiPage';
import { AuditPage } from '../pages/AuditPage';
import { CollectionTemplatesPage } from '../pages/CollectionTemplatesPage';
import { DashboardPage } from '../pages/DashboardPage';
import { HdlLibraryPage } from '../pages/HdlLibraryPage';
import { HomePage } from '../pages/home/HomePage';
import AcceptPage from '../pages/AcceptPage';
import { LoginPage } from '../pages/LoginPage';
import { LogsPage } from '../pages/LogsPage';
import { OverviewPage } from '../pages/OverviewPage';
import { PlaceholderPage } from '../pages/PlaceholderPage';
import { PodsPage } from '../pages/PodsPage';
import { ReportsPage } from '../pages/ReportsPage';
import { RulesPage } from '../pages/RulesPage';
import { RunsPage } from '../pages/RunsPage';
import { UsersPage } from '../pages/UsersPage';
import { WorkspaceDetailPage } from '../pages/WorkspaceDetailPage';
import { WorkspacesPage } from '../pages/WorkspacesPage';
import { homeFor, PAGES, type PageDef } from './pages';
import { RouteError } from './RouteError';
import { Shell, type RouteHandle } from './Shell';

/** Pages built so far; the rest show their roadmap phase. */
const BUILT: Record<string, ComponentType> = {
  overview: OverviewPage,
  workspaces: WorkspacesPage,
  pods: PodsPage,
  users: UsersPage,
  'hdl-library': HdlLibraryPage,
  'collection-templates': CollectionTemplatesPage,
  rules: RulesPage,
  runs: RunsPage,
  ai: AiPage,
  logs: LogsPage,
  reports: ReportsPage,
  audit: AuditPage,
  dashboard: DashboardPage,
};

/** Detail routes built so far (an opened workspace); the rest are placeholders. */
const DETAIL_BUILT: Record<string, ComponentType> = {
  workspaces: WorkspaceDetailPage,
  logs: LogsPage,
};

/** Extra path segments a page accepts, per §B3. */
const DETAIL_ROUTES: Record<string, string> = {
  workspaces: ':id',
  logs: ':uploadId',
};

function RequireSession() {
  const me = useMe();
  if (me.isPending) return <BootSplash />;
  if (me.error) {
    return (
      <EmptyNote>
        Could not reach the API.
        <br />
        <span className="mono">{me.error.message}</span>
      </EmptyNote>
    );
  }
  if (!me.data) return <Navigate to="/login" replace />;
  return <Shell me={me.data} />;
}

function Guarded({ page, detail }: { page: PageDef; detail?: boolean }) {
  const me = useSignedIn();
  if (!page.roles.includes(me.role)) return <Navigate to={homeFor(me.role)} replace />;
  const Built = detail ? DETAIL_BUILT[page.id] : BUILT[page.id];
  return Built ? <Built /> : <PlaceholderPage page={page} me={me} />;
}

function NotFound() {
  const params = useParams();
  return (
    <div className="page">
      <Panel>
        <EmptyNote>
          Nothing lives at <span className="mono">/{params['*']}</span>.
        </EmptyNote>
      </Panel>
    </div>
  );
}

export const routes: RouteObject[] = [
  /* Both outside the session: `/` says what the console is for and sends
     people to sign in, and signed in it means the role's home page as it
     always has (pages/HomePage). A page that has to explain itself to
     somebody who is not signed in cannot sit behind the session. */
  { index: true, element: <HomePage />, errorElement: <RouteError /> },
  { path: '/login', element: <LoginPage />, errorElement: <RouteError /> },
  /* Where an invitation's mail lands. Outside the session by necessity:
     nobody arriving here has one yet (pages/AcceptPage). */
  { path: '/accept', element: <AcceptPage />, errorElement: <RouteError /> },
  {
    element: <RequireSession />,
    // One for the shell itself, so a throw in the sidebar or the session
    // check still lands somewhere a person can read and act on.
    errorElement: <RouteError />,
    children: [
      ...PAGES.map((page): RouteObject => {
        const handle: RouteHandle = { page };
        const detail = DETAIL_ROUTES[page.id];
        return {
          path: page.path,
          element: <Outlet />,
          children: [
            /* On the page route rather than on the shell: react-router shows
               the nearest errorElement in place of the route that threw, so
               the shell around it stays and only the broken page goes. */
            { index: true, element: <Guarded page={page} />, errorElement: <RouteError />, handle },
            ...(detail
              ? [
                  {
                    path: detail,
                    element: <Guarded page={page} detail />,
                    errorElement: <RouteError />,
                    handle,
                  },
                ]
              : []),
          ],
        };
      }),
      { path: '*', element: <NotFound /> },
    ],
  },
];
