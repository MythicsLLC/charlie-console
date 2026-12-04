/* The motion of the front page.
 *
 * Two kinds of thing live here, and the difference is the whole design:
 *
 *   State      which section you are in, and whether the page has been
 *              scrolled at all. This is information, not decoration, so it
 *              runs for everybody - reduced motion included.
 *   Movement   one orchestrated entrance, one reveal per section as it
 *              arrives, and the three figures in the hero counting up. All
 *              of it is inside a `gsap.matchMedia` gated on
 *              `(prefers-reduced-motion: no-preference)`.
 *
 * The rule the file is held to: the resting state is what the stylesheet
 * already draws. Nothing is hidden in CSS waiting to be animated in, so if
 * this module never runs - a chunk that failed to load, an error thrown
 * above it, reduced motion asked for - the page is complete, still and
 * readable, with every figure on it reading what it should. Every tween
 * below therefore starts `from` an offset and lands on what CSS already
 * says, and nothing anywhere sets an element to `opacity: 0` and waits.
 *
 * What it deliberately does not do, having been the opposite once: it does
 * not touch the scroll. No ScrollSmoother, no pinning, no wheel handlers, no
 * `containerAnimation`, no scrubbing. The browser's scroll is better than
 * ours at every single thing a reader wants from it, and anchors, find-in-
 * page, keyboard paging and the scrollbar all keep working because we left
 * them alone. Smooth anchor scrolling is one line of CSS in home.css.
 *
 * Two plugins, both earning it:
 *   ScrollTrigger  the section reveals, the nav's current section, and the
 *                  header's shadow once the page has moved.
 *   SplitText      the headline, a word at a time, once, on arrival.
 */

import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { SplitText } from 'gsap/SplitText';
import type { RefObject } from 'react';

import { NAV } from './content';

/* Registered when the page is built rather than when the module is imported:
 * registering ScrollTrigger reaches straight for `window.matchMedia`, and a
 * module that does that on import cannot be imported anywhere there is no
 * browser - a test renderer, say - however little of it is used. */
let registered = false;
function register() {
  if (registered || typeof window === 'undefined') return;
  registered = true;
  gsap.registerPlugin(useGSAP, ScrollTrigger, SplitText);
}

/** A number counting up to what the markup already says. Keeps the grouping
 *  the locale uses, so 1,284 never flickers through 1284. */
function tally(el: HTMLElement, to: number) {
  const count = { n: 0 };
  return gsap.to(count, {
    n: to,
    duration: 1.1,
    ease: 'power2.out',
    onUpdate: () => {
      el.textContent = Math.round(count.n).toLocaleString();
    },
    /* Whatever happens - killed, reverted, interrupted - it ends on the
       figure the server rendered rather than wherever the tween got to. */
    onInterrupt: () => {
      el.textContent = to.toLocaleString();
    },
  });
}

export function useHomeMotion(root: RefObject<HTMLDivElement | null>, enabled: boolean) {
  useGSAP(
    () => {
      if (!enabled || !root.current) return;
      register();

      const q = gsap.utils.selector(root);
      const top = q('[data-top]')[0] as HTMLElement | undefined;

      /* ------------------------------------------------------------ state */

      /* The header earns its border and shadow only once the page has moved,
         so at rest it sits on the hero with nothing between them. */
      if (top) {
        ScrollTrigger.create({
          start: 'top -4',
          end: 'max',
          toggleClass: { targets: top, className: 'is-stuck' },
        });
      }

      /* Which section the reader is in. `aria-current` rather than a class
         alone, because "where am I" is exactly what that attribute is for
         and a sighted reader is not the only one who wants to know. */
      const links = new Map<string, HTMLElement>();
      for (const link of q('[data-nav]')) {
        links.set((link as HTMLElement).dataset.nav!, link as HTMLElement);
      }
      const mark = (id: string) => {
        for (const [key, link] of links) {
          if (key === id) link.setAttribute('aria-current', 'true');
          else link.removeAttribute('aria-current');
        }
      };
      for (const { id } of NAV) {
        const section = document.getElementById(id);
        if (!section || !links.has(id)) continue;
        ScrollTrigger.create({
          trigger: section,
          start: 'top 45%',
          end: 'bottom 45%',
          onToggle: (self) => {
            if (self.isActive) mark(id);
          },
        });
      }

      /* --------------------------------------------------------- movement */

      const mm = gsap.matchMedia();

      mm.add('(prefers-reduced-motion: no-preference)', () => {
        /* The entrance. One timeline, in the order the eye reads: the kicker,
           the headline a word at a time, the sub, the buttons, the note, then
           the console frame lifting into place behind them. It runs once, on
           load, and it is the only choreographed moment on the page - which
           is what makes it land. */
        const rise = q('[data-rise]').sort(
          (a, b) => Number((a as HTMLElement).dataset.rise) - Number((b as HTMLElement).dataset.rise),
        );
        const heading = q('#hm-h1')[0] as HTMLElement | undefined;
        const intro = gsap.timeline({ defaults: { ease: 'power3.out' } });

        intro.from(rise, {
          y: 16,
          opacity: 0,
          duration: 0.68,
          stagger: 0.085,
        });

        /* The one place a word moves on its own. Split after the font has
           settled, because a split measured against a fallback face re-wraps
           when the real one lands. */
        if (heading) {
          const split = SplitText.create(heading, { type: 'words', aria: 'none' });
          intro.from(
            split.words,
            { y: '0.5em', opacity: 0, duration: 0.6, stagger: 0.035 },
            /* With the headline's own rise, not after it: the words arrive
               as the block does rather than the block arriving empty. */
            0.085,
          );
          /* Put the heading back as one run of text, so nothing downstream -
             find-in-page, a translation tool, a copy - meets a bag of spans. */
          intro.add(() => split.revert());
        }

        /* Each section as it arrives: the same small lift, in document order,
           once. `batch` so twenty cards entering together are one timeline
           and not twenty competing triggers. */
        ScrollTrigger.batch(q('[data-reveal]'), {
          start: 'top 88%',
          once: true,
          batchMax: 6,
          onEnter: (batch) =>
            gsap.from(batch, {
              y: 18,
              opacity: 0,
              duration: 0.6,
              ease: 'power3.out',
              stagger: 0.07,
              /* The elements are visible at rest; `from` without this writes
                 the start state on the very first tick, which for anything
                 already on screen is a flash of nothing. */
              immediateRender: false,
            }),
        });

        /* The three figures in the hero frame, counted up the first time the
           frame is seen. They read 1,284 / 3 / 1,281 in the markup, so a
           still page shows the finished load rather than three zeros. */
        const shot = q('[data-shot]')[0];
        if (shot) {
          ScrollTrigger.create({
            trigger: shot,
            start: 'top 92%',
            once: true,
            onEnter: () => {
              for (const el of q('[data-tally]')) {
                tally(el as HTMLElement, Number((el as HTMLElement).dataset.tally));
              }
            },
          });
        }

        /* The file's lines, dealt out rather than appearing as a block: it is
           a file being written, and that is the one thing in the frame that
           is a process rather than a state. */
        const lines = q('[data-dat]');
        if (lines.length) {
          gsap.from(lines, {
            opacity: 0,
            x: -6,
            duration: 0.4,
            stagger: 0.09,
            delay: 0.75,
            ease: 'power2.out',
            immediateRender: false,
          });
        }

        return () => {
          intro.kill();
        };
      });

      return () => mm.revert();
    },
    { dependencies: [enabled], scope: root },
  );
}
