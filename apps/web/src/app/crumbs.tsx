/* Pages whose breadcrumb depends on loaded data (an opened workspace names
 * its business object and component) set it here; the shell shows it in
 * place of the route's static crumb. */

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

type Crumbs = string[] | null;

const CrumbContext = createContext<{ crumbs: Crumbs; setCrumbs: (c: Crumbs) => void }>({
  crumbs: null,
  setCrumbs: () => {},
});

export function CrumbProvider({ children }: { children: ReactNode }) {
  const [crumbs, setCrumbs] = useState<Crumbs>(null);
  return <CrumbContext.Provider value={{ crumbs, setCrumbs }}>{children}</CrumbContext.Provider>;
}

export const useCrumbOverride = () => useContext(CrumbContext).crumbs;

/** Show `parts` as the breadcrumb while the calling page is mounted. */
export function useCrumbs(parts: Crumbs): void {
  const { setCrumbs } = useContext(CrumbContext);
  const key = parts ? parts.join('\u0000') : '';
  useEffect(() => {
    setCrumbs(key ? key.split('\u0000') : null);
    return () => setCrumbs(null);
  }, [key, setCrumbs]);
}
