/* The theme is a data-theme attribute on <html> (§B1). With no attribute the
 * CSS follows prefers-color-scheme; the user's explicit choice is stored on
 * the server with their account. */

import { useEffect, useState } from 'react';

import type { Theme } from '../api/auth';

const DARK_QUERY = '(prefers-color-scheme: dark)';

export function applyTheme(preference: Theme | null, root: HTMLElement = document.documentElement): void {
  if (preference) root.setAttribute('data-theme', preference);
  else root.removeAttribute('data-theme');
}

export function effectiveTheme(preference: Theme | null, systemDark: boolean): Theme {
  return preference ?? (systemDark ? 'dark' : 'light');
}

export function toggled(preference: Theme | null, systemDark: boolean): Theme {
  return effectiveTheme(preference, systemDark) === 'dark' ? 'light' : 'dark';
}

export function useSystemDark(): boolean {
  const [dark, setDark] = useState(() => window.matchMedia?.(DARK_QUERY).matches ?? false);
  useEffect(() => {
    const query = window.matchMedia?.(DARK_QUERY);
    if (!query) return;
    const onChange = (event: MediaQueryListEvent) => setDark(event.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return dark;
}
