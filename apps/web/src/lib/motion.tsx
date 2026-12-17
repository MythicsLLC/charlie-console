/* The declarative half of the console's motion.
 *
 * Two libraries, each doing the thing the other is bad at:
 *
 *   GSAP      a layout that changes - the rule library's field moving
 *             from the middle of the page to the row over the table
 *             (`features/rules/motion.ts`). Flip measures two layouts
 *             and carries an element between them, which is not a thing
 *             a stylesheet or a React prop can express.
 *   motion    an element that *leaves*. React unmounts it, and after
 *             that there is nothing left for CSS to transition or for
 *             GSAP to hold; `AnimatePresence` keeps it mounted long
 *             enough to go.
 *
 * Anything that is neither - a control answering the pointer, a thing
 * appearing where it already is - stays in the stylesheet, on the
 * console's own curve and lengths (`--ease-glide`, `--dur-*`). A library
 * is not a reason to move motion out of CSS.
 *
 * `LazyMotion` with `m` rather than `motion`: the components carry no
 * features of their own, and the feature bundle arrives in a chunk of
 * its own once the console is up (`./motion-features`). `strict` makes
 * the full `motion.*` components throw rather than quietly pulling that
 * bundle back into the main one.
 *
 * `reducedMotion="user"` is the whole of the reduced-motion handling
 * here: anything that moves or scales is dropped to a cut for anybody
 * who asked, while opacity and colour still change, so what happened is
 * still visible. The stylesheet does the same for everything it owns
 * (`styles/base.css`).
 */

import { domAnimation as _never, LazyMotion, MotionConfig } from 'motion/react';
import type { ReactNode } from 'react';

// Only so the lazily-loaded module keeps a type-level anchor to the one
// export it has; the value itself must not be referenced here.
export type DomAnimation = typeof _never;

/** Wraps the console once, around everything that might animate out. */
export function Motion({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion strict features={() => import('./motion-features').then((mod) => mod.default)}>
        {children}
      </LazyMotion>
    </MotionConfig>
  );
}
