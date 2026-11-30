import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
/* The product page is set as a document rather than as an app (pages/home):
 * the serif of the same superfamily for its headings, the mono the console
 * already speaks in for its data, and one hand for the notes in the margin. */
import '@fontsource/ibm-plex-serif/400.css';
import '@fontsource/ibm-plex-serif/600.css';
import '@fontsource/ibm-plex-serif/700.css';
import '@fontsource/caveat/500.css';
import '@charlie/ui/styles.css';
/* The island's own stylesheet, and then ours over the top of it. Without the
 * font we host, dynaura's fetches one from Google - which a console deployed
 * into a customer's network has no business doing. */
import 'dynaura/styles-no-font.css';
import './app/island.css';

import { ToastProvider } from '@charlie/ui';
import { Toaster } from 'dynaura';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';

import { BASE_PATH } from './api/client';
import { ClerkRoot } from './app/clerk';
import { routes } from './app/routes';

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false } },
});
const router = createBrowserRouter(routes, { basename: BASE_PATH || '/' });

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing from index.html');

createRoot(root).render(
  <StrictMode>
    <ClerkRoot>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <RouterProvider router={router} />
          {/* Outside the router on purpose: the island reports work that
              outlives the page that started it, so it must not be part of
              any page. What goes on it is `app/LiveIsland`. The app's own
              toast is centred at the top; this sits at the bottom, so a
              push can be running while something else is confirmed. */}
          <Toaster position="bottom" offset={18} swipe="down" haptics={false} />
        </ToastProvider>
      </QueryClientProvider>
    </ClerkRoot>
  </StrictMode>,
);
