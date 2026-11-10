/* Arriving on a page because the search found something on it.
 *
 * A page and a workspace have routes of their own, so searching for one
 * opens it. A rule, a pod, a report and a user do not: they live in a list,
 * and a route per record is a bigger change than a search box should make.
 * So the search opens the list with `?find=<name>` on it, and the page puts
 * that record in front of the person in whatever way suits it - selecting
 * it, or lighting up its row and scrolling to it.
 *
 * A query parameter rather than the router's location state, because it is
 * the only one of the two that is a fact about the page: it is right after a
 * reload, it is right on Back, it can be sent to somebody, and the page can
 * drop it in an event handler when the person looks at something else. The
 * same thing in location state would have to be remembered and forgotten
 * from an effect, which is a render cascade to say "somebody arrived here".
 */

import { useCallback } from 'react';
import { useSearchParams } from 'react-router';

/** The search parameter the search box navigates with. */
export const FIND = 'find';

/** What this page was opened to find, and how to stop pointing at it. The
 *  page drops it as soon as the person chooses something else, so the mark
 *  belongs to the arrival rather than to the page. */
export function useFound(): [found: string, clear: () => void] {
  const [params, setParams] = useSearchParams();
  const found = params.get(FIND) ?? '';
  const clear = useCallback(() => {
    if (!found) return;
    const next = new URLSearchParams(params);
    next.delete(FIND);
    // Replace: looking at something else is not a place to come Back to.
    setParams(next, { replace: true });
  }, [found, params, setParams]);
  return [found, clear];
}

/** Whether this row is the one the search was looking for. Compared without
 *  case and without the spaces around it, because what is being compared is
 *  what somebody typed into a box. */
export const isFound = (found: string, name: string): boolean =>
  !!found.trim() && found.trim().toLowerCase() === name.trim().toLowerCase();

/** A ref for the row the search was looking for, which brings it into view
 *  as it is laid out, and nothing at all for every other row.
 *
 *  `block: 'center'` rather than 'nearest': the row is being pointed at, and
 *  one that happened to be in view already would not move, leaving nothing
 *  to say which of them was meant. */
export function scrollToFound(found: boolean): ((el: HTMLElement | null) => void) | undefined {
  if (!found) return undefined;
  return (el) => el?.scrollIntoView({ block: 'center' });
}
