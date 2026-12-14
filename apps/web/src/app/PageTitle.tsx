/* What the tab says, and what a screen reader hears on arriving.
 *
 * A console that never changes its title is a console where every page is
 * called "Mythics HDL Console": the tab strip is twelve identical tabs, the
 * history is twelve identical entries, and a screen reader announces the
 * same five words however far you have moved (WCAG 2.4.2, Page Titled).
 *
 * The title is the breadcrumb read backwards - deepest part first, because
 * a tab is read from its left edge and that is where the one word telling
 * two tabs apart has to be. `PersonName · ACME UAT Migration · charlie`,
 * not `charlie · ACME UAT Migration · PersonName`.
 *
 * Moving between pages in a single-page app is silent: nothing reloads, so
 * no assistive technology has anything to announce, and somebody who
 * followed a link is left listening to a page that has gone. The announcer
 * below says the new page's name once, politely, in a live region - and
 * moving the focus is `Shell`'s job, not this one's, because focus belongs
 * where the page starts rather than where the announcement is.
 */

import { useEffect, useRef, useState } from 'react';
import { useLocation, useMatches } from 'react-router';

import type { Me } from '../api/auth';
import { useCrumbOverride } from './crumbs';
import type { RouteHandle } from './Shell';

/** What follows every title, so a tab is recognisable with its text cut. */
const SUFFIX = 'charlie';

/** The parts of the current page's trail, in breadcrumb order. */
function useTrail(me: Me): string[] {
  const matches = useMatches();
  const match = [...matches].reverse().find((m) => (m.handle as RouteHandle | undefined)?.page);
  const handle = match?.handle as RouteHandle | undefined;
  const override = useCrumbOverride();
  return override ?? (handle ? handle.page.crumb(me.role, match?.params ?? {}) : []);
}

/** `PersonName · ACME UAT Migration · charlie`, or just the suffix. */
function titleOf(trail: string[]): string {
  const named = trail.filter((part) => part.trim());
  return [...named].reverse().concat(SUFFIX).join(' · ');
}

/** Keeps the document title and the route announcement in step with the
 *  page. Draws the announcement and nothing else. */
export function PageTitle({ me }: { me: Me }) {
  const trail = useTrail(me);
  const title = titleOf(trail);
  const { pathname } = useLocation();
  const [said, setSaid] = useState('');

  // The first page is announced by the browser, which has just loaded it.
  // Saying it again here would be the second time somebody heard it.
  const landed = useRef(pathname);
  const spoken = useRef(title);

  useEffect(() => {
    document.title = title;
  }, [title]);

  useEffect(() => {
    if (pathname === landed.current) return;
    // The trail arrives in two passes on a page that loads its own name:
    // the route's static crumb, then the data's. Announcing both would say
    // "Workspaces" and then "ACME UAT Migration" for one move, so only a
    // title that has settled on something new is spoken.
    if (title === spoken.current) return;
    spoken.current = title;
    const page = trail.length ? [...trail].reverse().join(', ') : SUFFIX;
    // Cleared first: the same page reached twice is the same string, and a
    // live region says nothing when its text has not changed.
    setSaid('');
    const said = setTimeout(() => setSaid(page), 60);
    return () => clearTimeout(said);
  }, [pathname, title, trail]);

  return (
    <div className="visually-hidden" aria-live="polite" aria-atomic="true">
      {said}
    </div>
  );
}
