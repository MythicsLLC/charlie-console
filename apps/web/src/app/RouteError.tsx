/* What a page shows when its own code throws.
 *
 * Without this there is no error boundary anywhere in the console: React
 * unmounts the whole tree when a render throws, and the analyst is left on a
 * blank white page with the sidebar gone and no way back but the browser's
 * own reload. That is the worst thing a console holding somebody's load can
 * do, because the work it was in the middle of is still on the server and the
 * page no longer says so.
 *
 * It is mounted on each page route rather than on the shell, so the shell
 * stays: the sidebar, the search and the live island are all still there, and
 * the one broken page is the only thing replaced. `Try again` re-renders the
 * route without a round trip to the server, which is enough whenever the
 * throw came from a value that has since been refetched.
 */

import { Button, EmptyNote, Panel } from '@charlie/ui';
import { isRouteErrorResponse, useNavigate, useRouteError } from 'react-router';

function describe(error: unknown): string {
  if (isRouteErrorResponse(error)) return `${error.status} ${error.statusText}`;
  if (error instanceof Error) return error.message;
  return String(error ?? 'Something went wrong.');
}

export function RouteError() {
  const error = useRouteError();
  const navigate = useNavigate();
  // Not shown to the reader, who cannot act on a stack: logged, so the
  // browser console still has it when somebody is asked what happened.
  console.error('The page stopped:', error);

  return (
    <div className="page">
      <Panel>
        <EmptyNote
          action={
            <Button variant="primary" onClick={() => navigate(0)}>
              Try again
            </Button>
          }
        >
          This page stopped. Nothing you have saved is lost — work already sent is on the server.
          <br />
          <span className="mono">{describe(error)}</span>
        </EmptyNote>
      </Panel>
    </div>
  );
}
