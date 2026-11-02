/* Whether the window is too narrow to read a list and a rule side by side.
 *
 * Asked in JavaScript rather than answered in CSS because the two halves are
 * not both rendered at that width: the rule panel fetches its history and
 * where it is used, and a panel nobody can see should not be asking the
 * server for anything. The breakpoint is the one the stylesheet uses for the
 * same split, kept here as the one place that states it.
 */

import { useEffect, useState } from 'react';

export const SPLIT_AT = '(max-width: 1000px)';

const asked = (): boolean => typeof window !== 'undefined' && window.matchMedia(SPLIT_AT).matches;

export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(asked);
  useEffect(() => {
    const media = window.matchMedia(SPLIT_AT);
    const answer = () => setNarrow(media.matches);
    answer();
    media.addEventListener('change', answer);
    return () => media.removeEventListener('change', answer);
  }, []);
  return narrow;
}
