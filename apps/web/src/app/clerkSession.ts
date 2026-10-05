/* What the rest of the app needs to know about Clerk (see clerk.tsx). */

import { createContext, useContext } from 'react';

/** The build's Clerk publishable key; undefined means dev login or SSO instead. */
export const CLERK_KEY: string | undefined = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY || undefined;

/** Where the browser reaches Clerk when it's proxied through this site
 * (e.g. https://ai.smarterp.com/__clerk); undefined means Clerk's own host. */
export const CLERK_PROXY_URL: string | undefined = import.meta.env.VITE_CLERK_PROXY_URL || undefined;

export type SignOut = () => Promise<void>;

export const ClerkSignOut = createContext<SignOut>(async () => {});

/** Ends the Clerk session too, so the next visitor can't walk straight back in. */
export const useClerkSignOut = (): SignOut => useContext(ClerkSignOut);
