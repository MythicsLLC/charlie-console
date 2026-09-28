import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useClerkSignOut } from '../app/clerkSession';
import { api, ApiError, setCsrfToken } from './client';

export type Role = 'admin' | 'analyst' | 'customer';
export type Theme = 'light' | 'dark';

export interface Me {
  id: number;
  username: string;
  displayName: string;
  role: Role;
  theme: Theme | null;
  csrfToken: string;
}

export interface AuthConfig {
  mode: 'dev' | 'oidc' | 'clerk';
  devUsers: Array<{ username: string; displayName: string; role: Role }>;
  /** Clerk mode: the instance the API trusts (must match the web build's). */
  clerkPublishableKey: string | null;
}

const ME = ['me'] as const;

/** The signed-in account, or null when there is no session. */
export function useMe() {
  return useQuery({
    queryKey: ME,
    queryFn: async (): Promise<Me | null> => {
      try {
        const me = await api<Me>('/api/me');
        setCsrfToken(me.csrfToken);
        return me;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setCsrfToken(null);
          return null;
        }
        throw err;
      }
    },
    staleTime: 60_000,
    retry: false,
  });
}

/** The signed-in account, for components that only render inside the shell. */
export function useSignedIn(): Me {
  const me = useMe();
  if (!me.data) throw new Error('Rendered outside a signed-in session');
  return me.data;
}

export function useAuthConfig() {
  return useQuery({ queryKey: ['auth-config'], queryFn: () => api<AuthConfig>('/api/auth/config') });
}

export function useDevLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (username: string) => api<Me>('/api/auth/dev-login', { method: 'POST', body: { username } }),
    onSuccess: (me) => {
      setCsrfToken(me.csrfToken);
      client.setQueryData(ME, me);
    },
  });
}

/** Trades a Clerk session token for a Charlie session (and a synced Neon user). */
export function useClerkLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (token: string) =>
      api<Me>('/api/auth/clerk', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }),
    onSuccess: (me) => {
      setCsrfToken(me.csrfToken);
      client.setQueryData(ME, me);
    },
  });
}

export function useSignOut() {
  const client = useQueryClient();
  const clerkSignOut = useClerkSignOut();
  return useMutation({
    mutationFn: async () => {
      try {
        await api<void>('/api/auth/logout', { method: 'POST' });
      } finally {
        await clerkSignOut();
      }
    },
    onSettled: () => {
      setCsrfToken(null);
      client.clear();
      client.setQueryData(ME, null);
    },
  });
}

export function useSetTheme() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (theme: Theme | null) =>
      api<{ theme: Theme | null }>('/api/me/preferences', { method: 'PUT', body: { theme } }),
    onMutate: (theme) => {
      const previous = client.getQueryData<Me | null>(ME);
      if (previous) client.setQueryData(ME, { ...previous, theme });
      return { previous };
    },
    onError: (_err, _theme, context) => {
      if (context?.previous) client.setQueryData(ME, context.previous);
    },
  });
}
