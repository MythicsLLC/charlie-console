/* Route table. Every page route is generated from PAGES, and each is guarded
 * by the page's roles: a role that may not open a page is sent home. */

import { EmptyNote, Panel } from '@charlie/ui';
import { Navigate, Outlet, useParams, type RouteObject } from 'react-router';

import { useMe, type Me } from '../api/auth';
import { LoginPage } from '../pages/LoginPage';
import { PlaceholderPage } from '../pages/PlaceholderPage';
import { homeFor, PAGES, type PageDef } from './pages';
import { Shell, type RouteHandle } from './Shell';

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

function useSignedIn(): Me {
  const me = useMe();
  if (!me.data) throw new Error('Rendered outside RequireSession');
  return me.data;
}

function Guarded({ page }: { page: PageDef }) {
  const me = useSignedIn();
  if (!page.roles.includes(me.role)) return <Navigate to={homeFor(me.role)} replace />;
  return <PlaceholderPage page={page} me={me} />;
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
            ...(detail ? [{ path: detail, element: <Guarded page={page} />, handle }] : []),
          ],
        };
      }),
      { path: '*', element: <NotFound /> },
    ],
  },
];
