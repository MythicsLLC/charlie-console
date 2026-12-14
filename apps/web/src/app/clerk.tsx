/* Clerk, when the build has a publishable key (VITE_CLERK_PUBLISHABLE_KEY).
 *
 * Clerk only proves who someone is. The login page trades the Clerk session
 * token for a Charlie session once (/api/auth/clerk); after that the app runs
 * on Charlie's own cookie exactly as with SSO. Without a key (local
 * development) nothing here renders and dev login is used instead. */

import { ClerkProvider, useClerk } from '@clerk/react';
import type { ReactNode } from 'react';

import { withBase } from '../api/client';
import { CLERK_KEY, CLERK_PROXY_URL, ClerkSignOut, type SignOut } from './clerkSession';

function ProvideSignOut({ children }: { children: ReactNode }) {
  const clerk = useClerk();
  const signOut: SignOut = () => clerk.signOut({ redirectUrl: withBase('/login') });
  return <ClerkSignOut.Provider value={signOut}>{children}</ClerkSignOut.Provider>;
}

export function ClerkRoot({ children }: { children: ReactNode }) {
  if (!CLERK_KEY) return <>{children}</>;
  return (
    <ClerkProvider
      publishableKey={CLERK_KEY}
      proxyUrl={CLERK_PROXY_URL}
      afterSignOutUrl={withBase('/login')}
      signInFallbackRedirectUrl={withBase('/login')}
      signUpFallbackRedirectUrl={withBase('/login')}
      /* Nobody signs themselves up: an administrator provisions the account,
       * and that is what invites it. The one sign-up there is finishes an
       * invitation, so Clerk's sign-up URL is charlie's accept page - which
       * says what to do when it is reached without a ticket - and never
       * Clerk's hosted sign-up, which asks an invited person for everything
       * an administrator has already entered. */
      signUpUrl={withBase('/accept')}
    >
      <ProvideSignOut>{children}</ProvideSignOut>
    </ClerkProvider>
  );
}
