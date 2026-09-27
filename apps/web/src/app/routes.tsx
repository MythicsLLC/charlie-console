/* Route table. Every page route is generated from PAGES, and each is guarded
 * by the page's roles: a role that may not open a page is sent home. */

import { EmptyNote, Panel } from '@charlie/ui';
import type { ComponentType } from 'react';
import { Navigate, Outlet, useParams, type RouteObject } from 'react-router';

import { useMe, useSignedIn } from '../api/auth';
import { HdlLibraryPage } from '../pages/HdlLibraryPage';
import { LoginPage } from '../pages/LoginPage';
import { OverviewPage } from '../pages/OverviewPage';
import { PlaceholderPage } from '../pages/PlaceholderPage';
import { PodsPage } from '../pages/PodsPage';
import { RulesPage } from '../pages/RulesPage';
import { UsersPage } from '../pages/UsersPage';
import { WorkspacesPage } from '../pages/WorkspacesPage';
import { homeFor, PAGES, type PageDef } from './pages';
import { Shell, type RouteHandle } from './Shell';

/** Pages built so far; the rest show their roadmap phase. */
const BUILT: Record<string, ComponentType> = {
  overview: OverviewPage,
  workspaces: WorkspacesPage,
  pods: PodsPage,
  users: UsersPage,
  'hdl-library': HdlLibraryPage,
  rules: RulesPage,
};

/** Extra path segments a page accepts, per §B3. */
const DETAIL_ROUTES: Record<string, string> = {
  workspaces: ':id',
  logs: ':uploadId',
};

function RequireSession() {
  const me = useMe();
  if (me.isPending) return <div className="loading">Loading console…</div>;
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
  const Built = detail ? undefined : BUILT[page.id];
  // A detail route (an opened workspace, one upload's logs) is its own phase.
  const shown = detail && page.id === 'workspaces' ? { ...page, phase: 2 } : page;
  return Built ? <Built /> : <PlaceholderPage page={shown} me={me} />;
}

function Home() {
  return <Navigate to={homeFor(useSignedIn().role)} replace />;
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
  { path: '/login', element: <LoginPage /> },
  {
    element: <RequireSession />,
    children: [
      { index: true, element: <Home /> },
      ...PAGES.map((page): RouteObject => {
        const handle: RouteHandle = { page };
        const detail = DETAIL_ROUTES[page.id];
        return {
          path: page.path,
          element: <Outlet />,
          children: [
            { index: true, element: <Guarded page={page} />, handle },
            ...(detail ? [{ path: detail, element: <Guarded page={page} detail />, handle }] : []),
          ],
        };
      }),
      { path: '*', element: <NotFound /> },
    ],
  },
];
