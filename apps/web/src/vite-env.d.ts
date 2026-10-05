/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Clerk publishable key; empty for local dev login. Must match the API's CLERK_PUBLISHABLE_KEY. */
  readonly VITE_CLERK_PUBLISHABLE_KEY?: string;
  /** Clerk Frontend API proxy on this site; must match the API's CLERK_PROXY_URL. */
  readonly VITE_CLERK_PROXY_URL?: string;
}
