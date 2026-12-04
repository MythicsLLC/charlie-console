/* The motion of the front page.
 *
 * The page is a document and the browser's scroll is left alone - no
 * ScrollSmoother, no pinning, no wheel handlers, no normalizeScroll. What
 * makes it feel continuous instead is that most of what moves is *tied to the
 * scroll* rather than fired by it: the field behind the page, the hero's two
 * layers, the pipeline's rail, the band's cards and the bar across the top of
 * the header are all scrubbed, so they are wherever the scroll is at that
 * instant and there is no moment where something starts or stops on its own.
 * Scroll back and it all runs backwards, because it was never an event.
 *
 * Three kinds of thing live here, and the difference is the whole design:
 *
 *   State      which section you are in, and whether the page has moved.
 *              Information, not decoration, so it runs for everybody -
 *              reduced motion included.
 *   Travel     clicking an anchor. GSAP owns it rather than CSS, so it has
 *              the page's own ease, it can be interrupted by a flick of the
 *              wheel, and it lands clear of the sticky header. Under reduced
 *              motion the click is left alone and the browser jumps.
 *   Movement   the entrance, the scrubbed layers, and the reveals. All of it
 *              inside a `gsap.matchMedia` gated on
 *              `(prefers-reduced-motion: no-preference)`.
 *
 * One ease, `glide`, is on nearly everything that is not scrubbed. A page
 * where every element arrives on the same curve reads as one piece of
 * machinery; a page where each one was given whatever ease suited it reads as
 * a pile of animations. Anything scrubbed uses `none`, because with a scrub
 * the scroll *is* the ease and a second curve on top of it only makes the
 * link between hand and page harder to feel.
 *
 * The rule the file is held to: the resting state is what the stylesheet
 * already draws. Nothing is hidden in CSS waiting to be animated in, so if
 * this module never runs - a chunk that failed to load, an error thrown above
 * it, reduced motion asked for - the page is complete, still and readable,
 * with the rail drawn, every station lit, every record struck and every
 * figure reading what it should. Every tween below therefore starts `from` an
 * offset and lands on what CSS already says, and the two places that need a
 * different resting state for the animated path say so with a class
 * (`is-run`) that only this file ever adds.
 *
 * Four plugins, each earning it:
 *   ScrollTrigger  everything scrubbed, every reveal, the current section,
 *                  and the header's bar.
 *   ScrollToPlugin the anchors.
 *   SplitText      the headline by word, the section headings by line.
 *   CustomEase     `glide`, the one curve.
 */

import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { CustomEase } from 'gsap/CustomEase';
import { ScrollToPlugin } from 'gsap/ScrollToPlugin';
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
  gsap.registerPlugin(useGSAP, ScrollTrigger, ScrollToPlugin, SplitText, CustomEase);
  /* The page's one curve: a long tail that covers most of the distance early
     and settles rather than stopping. Everything that is not scrubbed is on
     it, including the travel between sections. */
  CustomEase.create('glide', '0.16, 1, 0.3, 1');
  /* A phone's address bar growing and shrinking is a resize, and refreshing
     every trigger each time it does makes a scrubbed page stutter on exactly
     the devices that can least afford it. */
  ScrollTrigger.config({ ignoreMobileResize: true });
}

/** A number counting up to what the markup already says. Keeps the grouping
 *  the locale uses, so 1,284 never flickers through 1284. */
function tally(el: HTMLElement, to: number) {
  const count = { n: 0 };
  return gsap.to(count, {
    n: to,
    duration: 1.4,
    ease: 'glide',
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
      const host = root.current;
      if (!enabled || !host) return;
      register();

      const q = gsap.utils.selector(host);
      const one = <T extends HTMLElement>(sel: string) => q(sel)[0] as T | undefined;
      const top = one('[data-top]');
      const barHeight = () => top?.offsetHeight ?? 60;
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      /* ------------------------------------------------------------ state */

      /* The header earns its bar and shadow only once the page has moved, so
         at rest it sits on the hero as part of it. */
      if (top) {
        ScrollTrigger.create({
          start: 'top -4',
          end: 'max',
          toggleClass: { targets: top, className: 'is-stuck' },
        });
      }

      /* Which section the reader is in. `aria-current` rather than a class
         alone, because "where am I" is exactly what that attribute is for and
         a sighted reader is not the only one who wants to know. */
      const links = new Map<string, HTMLElement>();
      for (const link of q('[data-nav]')) links.set((link as HTMLElement).dataset.nav!, link as HTMLElement);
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

      /* ----------------------------------------------------------- travel
       *
       * Every anchor on the page, through one listener on the root rather
       * than a handler per link, so the skip link, the header nav, the hero's
       * second button, "back to the top" and the footer are all the same
       * journey. CSS `scroll-behavior` is deliberately not set anywhere: the
       * browser animating towards a position while GSAP writes a new one
       * every frame is two things steering.
       *
       * `autoKill` lets a flick of the wheel cancel the trip, which is the
       * difference between a page that takes you somewhere and a page that
       * holds you still until it has finished.
       */
      const travel = (event: MouseEvent) => {
        if (event.defaultPrevented || event.button !== 0) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const link = (event.target as HTMLElement | null)?.closest('a[href^="#"]');
        if (!(link instanceof HTMLAnchorElement)) return;
        const id = link.getAttribute('href')!.slice(1);
        const target = id && document.getElementById(id);
        if (!target) return;
        /* Asked for less motion, the browser's own jump is the right answer
           and `scroll-margin-top` in the stylesheet keeps it clear of the
           header. Nothing to do but get out of the way. */
        if (still) return;
        event.preventDefault();
        gsap.to(window, {
          duration: 0.95,
          ease: 'glide',
          scrollTo: { y: target, offsetY: barHeight() + 14, autoKill: true },
          onComplete: () => {
            history.replaceState(null, '', `#${id}`);
            /* The trip has to end where a keyboard and a screen reader are
               too, or the next Tab carries on from the header. */
            target.setAttribute('tabindex', '-1');
            target.focus({ preventScroll: true });
          },
        });
      };
      host.addEventListener('click', travel);

      /* --------------------------------------------------------- movement */

      const mm = gsap.matchMedia();

      mm.add('(prefers-reduced-motion: no-preference)', () => {
        /* ---- the bar across the top of the header --------------------- */
        const progress = one('[data-progress]');
        if (progress) {
          gsap.fromTo(
            progress,
            { scaleX: 0 },
            {
              scaleX: 1,
              ease: 'none',
              transformOrigin: 'left center',
              scrollTrigger: { start: 0, end: 'max', scrub: 0.3 },
            },
          );
        }

        /* ---- the field behind the page --------------------------------
         *
         * Two fixed layers, moved at different rates for the whole length of
         * the page, which is the cheapest depth there is: the page is read
         * against something that is not quite still, and nothing about it
         * ever begins or ends. Transforms only - the wash is a pair of large
         * gradients, and anything that made the browser paint them again on
         * a scroll tick would cost more than the whole rest of this file. */
        const wash = one('[data-wash]');
        const rules = one('[data-rules]');
        if (wash || rules) {
          gsap
            .timeline({ scrollTrigger: { start: 0, end: 'max', scrub: 1.1 } })
            .fromTo(wash ?? [], { yPercent: 0 }, { yPercent: -14, ease: 'none' }, 0)
            .fromTo(rules ?? [], { yPercent: 0 }, { yPercent: -6, ease: 'none' }, 0);
        }

        /* ---- the entrance ---------------------------------------------
         *
         * One timeline, overlapping, in the order the eye reads. The
         * positions are negative offsets rather than a flat stagger so each
         * piece starts while the one before it is still moving: that overlap
         * is the difference between an entrance and a queue. */
        const rise = q('[data-rise]').sort(
          (a, b) => Number((a as HTMLElement).dataset.rise) - Number((b as HTMLElement).dataset.rise),
        );
        const heading = one('#hm-h1');
        const intro = gsap.timeline({ defaults: { ease: 'glide', duration: 0.9 } });
        /* Every heading on the page is split for its reveal and put straight
           back together again when it has finished. A heading left split is a
           heading whose lines are fixed divs: it stops re-wrapping when the
           window changes, and anything downstream - find-in-page, a
           translation tool, a copy - meets a bag of spans instead of a
           sentence. The set is what is still outstanding, so the revert at
           the end of this block only has to deal with the ones interrupted
           half way. */
        const splits = new Set<SplitText>();
        const put = (split: SplitText) => () => {
          if (!splits.delete(split)) return;
          split.revert();
        };

        intro.from(rise, { y: 20, autoAlpha: 0, stagger: 0.075 }, 0);

        /* The one place a word moves on its own, masked so each word rises
           out of the line above it rather than fading in place. */
        if (heading) {
          /* `aria` is left at its default, which labels the heading with the
             whole sentence and hides the pieces: a screen reader is read the
             headline, not nine words in nine boxes. */
          const split = SplitText.create(heading, { type: 'words', mask: 'words' });
          splits.add(split);
          intro.from(
            split.words,
            { yPercent: 108, duration: 1, stagger: 0.045, onComplete: put(split) },
            /* With the headline's own rise, not after it: the words arrive as
               the block does rather than the block arriving empty. */
            0.08,
          );
        }

        /* The console frame settles out of a slight tilt. It is the page's
           one piece of depth, and it finishes under the last of the text. */
        const shot = one('[data-shot]');
        if (shot) {
          intro.from(
            shot,
            {
              y: 34,
              autoAlpha: 0,
              rotationX: 7,
              transformPerspective: 1400,
              transformOrigin: 'center top',
              duration: 1.15,
            },
            0.24,
          );
          intro.from(q('[data-tile]'), { y: 10, autoAlpha: 0, stagger: 0.07, duration: 0.6 }, 0.75);
          /* The file's lines dealt out rather than appearing as a block: it is
             the one thing in the frame that is a process and not a state. */
          intro.from(q('[data-dat]'), { x: -8, autoAlpha: 0, stagger: 0.07, duration: 0.45 }, 0.9);
          /* The three figures, counted up under the rest of it. */
          intro.add(() => {
            for (const el of q('[data-tally]')) tally(el as HTMLElement, Number((el as HTMLElement).dataset.tally));
          }, 0.85);
        }

        /* ---- the hero leaving ------------------------------------------
         *
         * The two halves of the hero go up at different rates as it is
         * scrolled past, so the handover to the strip below has depth rather
         * than being a cut. They are well clear of the viewport by the time
         * the fade has gone anywhere, so nothing is ever read at half
         * opacity. */
        const hero = one('.hm-hero');
        if (hero) {
          gsap
            .timeline({ scrollTrigger: { trigger: hero, start: 'top top', end: 'bottom top', scrub: 0.6 } })
            .fromTo(q('.hm-hero-text'), { yPercent: 0 }, { yPercent: -16, autoAlpha: 0.3, ease: 'none' }, 0)
            .fromTo(shot ?? [], { yPercent: 0 }, { yPercent: -5, ease: 'none' }, 0);
        }

        /* ---- every section heading, by line ----------------------------
         *
         * Split on arrival rather than up front, because a heading split
         * against a fallback face re-wraps when the real one lands and the
         * lines are then measured in the wrong places. `document.fonts.ready`
         * below is the other half of that. */
        for (const head of q('.hm-sec-head h2, .hm-end h2')) {
          const split = SplitText.create(head as HTMLElement, { type: 'lines', mask: 'lines' });
          splits.add(split);
          gsap.from(split.lines, {
            yPercent: 104,
            duration: 0.95,
            ease: 'glide',
            stagger: 0.09,
            onComplete: put(split),
            scrollTrigger: { trigger: head as HTMLElement, start: 'top 88%', once: true },
          });
        }

        /* ---- everything else, as it arrives ----------------------------
         *
         * `batch` so a row of cards entering together is one stagger and not
         * six triggers racing. They start well below the fold and are settled
         * long before they are read. */
        ScrollTrigger.batch(q('[data-reveal]'), {
          start: 'top 90%',
          once: true,
          batchMax: 6,
          onEnter: (batch) =>
            gsap.from(batch, {
              y: 26,
              autoAlpha: 0,
              duration: 0.85,
              ease: 'glide',
              stagger: 0.075,
              overwrite: true,
              /* The elements are visible at rest; `from` without this writes
                 the start state on the very first tick, which for anything
                 already on screen is a flash of nothing. */
              immediateRender: false,
            }),
        });

        /* ---- the pipeline ----------------------------------------------
         *
         * The showpiece, and the one place the scrub is doing something the
         * page could not say any other way: the rail fills as you travel the
         * section, each station lights as the fill reaches it, and its words
         * arrive with it. Four steps read as one run that you are moving
         * along rather than four cards that happened to fade in.
         *
         * `is-run` is the rest state changing hands: without it the rail is
         * full and every station lit, which is what a still page should show.
         * With it the stylesheet hands the rail's fill to `--fill` and this
         * timeline owns it. One class, added here and nowhere else. */
        const wrap = one('[data-steps]');
        const rail = one('[data-rail]');
        const steps = q('[data-step]');
        if (wrap && rail && steps.length) {
          wrap.classList.add('is-run');
          const run = gsap.timeline({
            scrollTrigger: { trigger: wrap, start: 'top 76%', end: 'bottom 78%', scrub: 0.65 },
          });
          run.fromTo(rail, { '--fill': 0 }, { '--fill': 1, ease: 'none', duration: 1 }, 0);
          steps.forEach((step, i) => {
            /* Each station takes a fifth of the run and is placed where the
               rail reaches it, so the light and the words are the same event.
               Short, because a scrubbed fade that is long is a paragraph
               someone can stop halfway through. */
            const at = i * 0.235;
            run.fromTo(
              step.querySelector('[data-dot]')!,
              { scale: 0.4, opacity: 0.25 },
              { scale: 1, opacity: 1, ease: 'none', duration: 0.1 },
              at,
            );
            run.fromTo(
              step.querySelectorAll('[data-step-line]'),
              { y: 14, autoAlpha: 0 },
              { y: 0, autoAlpha: 1, ease: 'none', duration: 0.16, stagger: 0.035 },
              at + 0.02,
            );
          });
        }

        /* ---- the records that were held --------------------------------
         *
         * Struck one after another as the panel arrives. The bars rest drawn,
         * so a still page shows what the rules decided rather than the moment
         * before they ran. */
        const strikes = q('[data-strike]');
        if (strikes.length) {
          gsap.from(strikes, {
            scaleX: 0,
            transformOrigin: 'left center',
            duration: 0.5,
            ease: 'glide',
            stagger: 0.13,
            immediateRender: false,
            scrollTrigger: { trigger: one('[data-held-panel]')!, start: 'top 78%', once: true },
          });
        }

        /* ---- the band ---------------------------------------------------
         *
         * The four things a load leaves behind drift against the band they
         * sit on while it goes past. A few pixels, scrubbed: it is depth
         * rather than an effect, and you should notice the band has one
         * without being able to say why. */
        const band = one('.hm-sec-band');
        if (band) {
          gsap.fromTo(
            q('.hm-kept'),
            { yPercent: 4 },
            {
              yPercent: -4,
              ease: 'none',
              scrollTrigger: { trigger: band, start: 'top bottom', end: 'bottom top', scrub: 0.8 },
            },
          );
        }

        /* A heading measured against a fallback face is a heading measured in
           the wrong place, and every trigger below it is then off by whatever
           the real face changed. */
        document.fonts?.ready.then(() => ScrollTrigger.refresh());

        return () => {
          intro.kill();
          for (const split of [...splits]) put(split)();
          wrap?.classList.remove('is-run');
        };
      });

      return () => {
        host.removeEventListener('click', travel);
        mm.revert();
      };
    },
    { dependencies: [enabled], scope: root },
  );
}
