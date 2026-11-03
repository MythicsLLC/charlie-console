/* The rule list's pane: how wide it may be, where that is remembered, and
 * who holds it.
 *
 * The page holds it rather than the list, because the page has to be able to
 * unfold it: a number on the library's overview narrows the list, and
 * narrowing a list nobody can see is a click that does nothing. It is here
 * rather than in the list's own file so that file exports components and
 * nothing else, which is what keeps fast refresh working.
 */

import { usePane, type Pane } from '../../lib/usePane';

/** Where this pane's width and fold are remembered, and how far it may go.
 *  The floor keeps a rule's name and its badges readable; the ceiling leaves
 *  the rule itself the larger half of a 1100px screen. */
const KEYS = { collapsed: 'charlie-rules-collapsed', width: 'charlie-rules-width' };
const WIDTH = { min: 280, max: 720, start: 440 };

export function useRulePane(): Pane {
  return usePane(KEYS, WIDTH);
}
