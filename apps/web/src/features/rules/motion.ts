/* The library's one moment of motion.
 *
 * The page opens on a field in the middle of an empty page, and answers
 * with a table under a compact row of controls. Those are two places for
 * the same field to be, and with nothing between them the field does not
 * move - it vanishes from the middle and appears at the top, which reads
 * as two pages rather than as one page answering. So it travels.
 *
 * This is the only thing in the console GSAP does rather than CSS, and it
 * is here because it is the only one CSS cannot do: the field changes the
 * box it lives in - a centred grid 640px wide becomes one control in a
 * flex row - and no transition can tween a layout. Flip measures where
 * the field was, lets React put it where it now belongs, and carries it
 * from the first to the second.
 *
 * The rule this is held to is the front page's (`pages/home/motion.ts`):
 * the resting state is what the stylesheet already draws. Nothing is
 * hidden here waiting to be animated in, so if this never runs - reduced
 * motion asked for, the chunk failed, an error thrown above it - the
 * library is complete and still in whichever of its two states it is in,
 * and the only thing missing is the journey between them.
 *
 * One curve, `glide`, which is `--ease-glide` in the stylesheet and the
 * same curve the front page runs on.
 */

import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { CustomEase } from 'gsap/CustomEase';
import { Flip } from 'gsap/Flip';
import { useRef, type RefObject } from 'react';

/* Registered on first use rather than at import, so a module that only
 * reads a type off this file does not drag two plugins in with it. The
 * front page registers the same ease for itself; creating it twice is
 * creating it once, with the same four numbers. */
let ready = false;
function register(): void {
  if (ready) return;
  gsap.registerPlugin(useGSAP, Flip, CustomEase);
  CustomEase.create('glide', '0.16, 1, 0.3, 1');
  ready = true;
}

/** The search field, carried between the resting page and the answered
 *  one. `asked` is which of the two the library is in. */
export function useFieldTravel(root: RefObject<HTMLElement | null>, asked: boolean): void {
  // Where the field was when this last ran, and which state that was.
  const was = useRef<{ state: ReturnType<typeof Flip.getState>; asked: boolean } | null>(null);

  useGSAP(
    () => {
      register();
      const field = root.current?.querySelector('.rule-search');
      if (!field) return;

      const from = was.current;
      // Measured for next time before anything else: an early return
      // below must still leave a reading, or the journey after it would
      // start from wherever the field was two states ago.
      was.current = { state: Flip.getState(field), asked };

      // The first run has nothing to come from, and a re-run in the same
      // state has nowhere to go.
      if (!from || from.asked === asked) return;

      const mm = gsap.matchMedia();
      mm.add('(prefers-reduced-motion: no-preference)', () => {
        Flip.from(from.state, {
          targets: field,
          duration: 0.42,
          ease: 'glide',
          // The field is the only thing carried. The table and the
          // pickers are already where they belong, and dragging them
          // along would make an answer look like a page rebuilding.
          scale: true,
          // It crosses the rest of the page on the way, so it travels
          // over it rather than through it.
          zIndex: 2,
        });
      });
      return () => mm.revert();
    },
    { dependencies: [asked], scope: root },
  );
}
