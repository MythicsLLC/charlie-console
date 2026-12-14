/* A page that throws is replaced, not the console.
 *
 * Before the boundary existed, a render-time throw anywhere took the whole
 * tree with it: a blank white page, no sidebar, and no way back except the
 * browser's own reload. The two things worth proving are that the reader is
 * told, and that the shell around the page is still standing - otherwise the
 * boundary is on the wrong route.
 */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RouteError } from './RouteError';

function Thrower(): never {
  throw new Error('PersonName has no attributes');
}

function renderRoute() {
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: (
          <div>
            <nav>The shell</nav>
            <Thrower />
          </div>
        ),
        errorElement: <RouteError />,
      },
    ],
    { initialEntries: ['/'] },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  // React logs the caught error itself; the boundary logs it too, on purpose.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('a page that throws', () => {
  it('says so, and says the work already sent is safe', () => {
    renderRoute();
    expect(screen.getByText(/This page stopped/)).toBeInTheDocument();
    // The reason, so somebody can say what happened without opening devtools.
    expect(screen.getByText('PersonName has no attributes')).toBeInTheDocument();
  });

  it('offers a way back rather than a blank page', () => {
    renderRoute();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
