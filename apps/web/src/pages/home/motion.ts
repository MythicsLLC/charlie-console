/* The motion of the product page.
 *
 * It all hangs off one rule: the resting state is what the CSS already draws.
 * Everything below animates *from* somewhere else, so with reduced motion
 * asked for - or with this file never running at all - the page is the same
 * page, read rather than played. That is also why every scene is built inside
 * `gsap.matchMedia('(prefers-reduced-motion: no-preference)')`: GSAP reverts
 * the whole lot if the preference flips, and leaves the page standing.
 *
 * What each piece is for, since a page that uses everything for its own sake
 * is a showreel and not a product page:
 *
 *   ScrollSmoother  the scroll itself, and the parallax `data-speed` on the
 *                   plates, which is what makes a flat page feel like depth.
 *   ScrollTrigger   the pinned journey, every entrance, the progress rail.
 *   SplitText       headings arrive a line at a time, the name a letter.
 *   ScrambleText    text that is *resolving*: a row settling into a key, a
 *                   count coming down as the rules take records out.
 *   MotionPath      one record's actual route through the four stations.
 *   MorphSVG        the grid becomes a file becomes the pod, which is the
 *                   argument of the whole page in one shape.
 *   DrawSVG         the pencil marks, drawn as they are reached.
 *   Physics2D       records the rules refuse, thrown off the page, because
 *                   "held back" should look like something.
 *   PhysicsProps    the spin on them while they go.
 *   Draggable       the sheet's tabs and the key chips: the two things on
 *                   this page you would actually touch.
 *   Inertia         so letting go of either one carries.
 *   Flip            a chip landing in the slot, and the record cards going
 *                   from a pile to a grid.
 *   ScrollTo        the two buttons that move the page.
 *   MotionPathHelper on `?path=1`, to tune the route without guessing.
 */

import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { Draggable } from 'gsap/Draggable';
import { DrawSVGPlugin } from 'gsap/DrawSVGPlugin';
import { Flip } from 'gsap/Flip';
import { InertiaPlugin } from 'gsap/InertiaPlugin';
import { MorphSVGPlugin } from 'gsap/MorphSVGPlugin';
import { MotionPathHelper } from 'gsap/MotionPathHelper';
import { MotionPathPlugin } from 'gsap/MotionPathPlugin';
import { Physics2DPlugin } from 'gsap/Physics2DPlugin';
import { PhysicsPropsPlugin } from 'gsap/PhysicsPropsPlugin';
import { ScrambleTextPlugin } from 'gsap/ScrambleTextPlugin';
import { ScrollSmoother } from 'gsap/ScrollSmoother';
import { ScrollToPlugin } from 'gsap/ScrollToPlugin';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { SplitText } from 'gsap/SplitText';
import type { RefObject } from 'react';

import { SHAPE } from './shapes';

/* Registered when the page is actually built rather than when the module is
 * imported: registering ScrollTrigger reaches straight for `window.matchMedia`,
 * and a module that does that on import cannot be imported anywhere there is
 * no browser - a test renderer, say - however little of it is used. */
let registered = false;
function register() {
  if (registered || typeof window === 'undefined') return;
  registered = true;
  gsap.registerPlugin(
    useGSAP,
    ScrollTrigger,
    ScrollSmoother,
    ScrollToPlugin,
    SplitText,
    ScrambleTextPlugin,
    MotionPathPlugin,
    MotionPathHelper,
    MorphSVGPlugin,
    DrawSVGPlugin,
    Physics2DPlugin,
    PhysicsPropsPlugin,
    Draggable,
    InertiaPlugin,
    Flip,
  );
}

/** The four stations, in the order a row meets them. */
const SAID = [
  'One sheet per component, as the customer typed it.',
  'A key of its own, built from the counts you named.',
  'Held back here, or cleared to go.',
  'Loaded, and Oracle says so in its own words.',
];

/** The keys a slot full of chips would actually produce. The point of the
 *  toy is that it is not a toy: this is what the transform does. */
function keysFor(ids: string[]): string[] {
  const person = ids.includes('person');
  const iter = ids.includes('iter');
  const numbers = ['100294', '100294', '100318', '100401'];
  const counts = ['1', '2', '1', '1'];
  return numbers.map((n, i) => {
    const head = person ? `P${n}` : 'P';
    return iter ? `${head}_${counts[i]}` : head;
  });
}

export function useHomeMotion(root: RefObject<HTMLDivElement | null>, enabled: boolean) {
  useGSAP(
    () => {
      if (!enabled || !root.current) return;
      register();
      const scope = root.current;
      const q = gsap.utils.selector(scope);

      const mm = gsap.matchMedia();

      mm.add('(prefers-reduced-motion: no-preference)', () => {
        // Listeners GSAP does not own, taken off again when the context goes.
        const cleanups: Array<() => void> = [];
        /* ----------------------------------------------- the scroll itself */
        const smoother = ScrollSmoother.create({
          wrapper: '#smooth-wrapper',
          content: '#smooth-content',
          smooth: 1.1,
          effects: true,
          speed: 1,
        });

        /* ------------------------------------------------------- the chrome */
        const rail = gsap.quickSetter(q('[data-rail]')[0] as Element, 'scaleY');
        const progress = ScrollTrigger.create({
          start: 0,
          end: 'max',
          onUpdate: (self) => rail(self.progress),
        });

        // The bar takes the colour of whatever is behind it: a light wash
        // over a near-black scene reads as a grey slab, not as glass.
        const bar = q('[data-bar]')[0]!;
        // Counted rather than toggled: `toggleClass` would have each of the
        // three near-black scenes taking the class off the moment it is not
        // itself the one behind the bar, and two of them never are.
        const behind = new Set<Element>();
        q('.scene.is-dark').forEach((scene) =>
          ScrollTrigger.create({
            trigger: scene,
            start: 'top 56px',
            end: 'bottom 56px',
            onToggle: (self) => {
              if (self.isActive) behind.add(scene);
              else behind.delete(scene);
              bar.classList.toggle('is-dark', behind.size > 0);
            },
          }),
        );

        // Both page-moving buttons go through the smoother, so the scroll
        // they start is the same scroll a wheel starts.
        /* A link straight to a section (`/#keys`) would otherwise be scrolled
           to by the browser inside the smoother's own wrapper, which leaves
           the window where it was: the scene is on screen and not one of its
           entrances has fired. Put the page where the hash asks through the
           smoother instead. */
        const hash = window.location.hash;
        if (hash && scope.querySelector(hash)) smoother.scrollTo(hash, false, 'top top');

        q('[data-goto]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const to = btn.getAttribute('data-goto')!;
            if (smoother) smoother.scrollTo(to, true, 'top top');
            else gsap.to(window, { duration: 1, scrollTo: { y: to, autoKill: true } });
          });
        });

        /* ---------------------------------------------------------- 1. hero */
        const name = SplitText.create(q('[data-split-chars]'), { type: 'chars,words', aria: 'auto' });
        const hero = gsap.timeline({ defaults: { ease: 'power3.out' } });
        hero
          .from(name.chars, {
            yPercent: 115,
            rotateX: -70,
            opacity: 0,
            stagger: 0.05,
            duration: 1,
            ease: 'back.out(1.5)',
          })
          .from(q('.mark-under .mark-stroke'), { drawSVG: '0% 0%', duration: 0.7, ease: 'power1.inOut' }, '-=0.35')
          .from(q('.hero-tagline, .hero-lede, .hero-actions'), { y: 24, opacity: 0, stagger: 0.09 }, '-=0.5')
          .to(
            q('[data-scramble-hero]'),
            {
              duration: 1.6,
              scrambleText: {
                text: 'MERGE|Worker|P100294_1|2026-01-01|HIRE',
                chars: 'XO10|_ABCDEF',
                speed: 0.5,
                revealDelay: 0.25,
              },
            },
            '-=0.9',
          );

        gsap.fromTo(q('[data-cue]'), { y: -4 }, { y: 4, duration: 0.9, ease: 'sine.inOut', repeat: -1, yoyo: true });

        /* The paper behind the name leans a little toward the pointer. It is
           the smallest amount of parallax that still reads as depth, and
           `quickTo` reuses one tween per axis instead of making a new one on
           every move. */
        const field = q('.hero-field')[0];
        if (field) {
          const leanX = gsap.quickTo(field, 'x', { duration: 0.7, ease: 'power3' });
          const leanY = gsap.quickTo(field, 'y', { duration: 0.7, ease: 'power3' });
          const lean = (e: PointerEvent) => {
            leanX((e.clientX / window.innerWidth - 0.5) * -26);
            leanY((e.clientY / window.innerHeight - 0.5) * -18);
          };
          window.addEventListener('pointermove', lean, { passive: true });
          cleanups.push(() => window.removeEventListener('pointermove', lean));
        }

        // The name goes with the scroll rather than sitting under the next
        // scene: what leaves the top of the page should look like it left.
        gsap.to(q('.is-hero .hero-name, .is-hero .hero-tagline'), {
          yPercent: -18,
          opacity: 0,
          ease: 'none',
          scrollTrigger: { trigger: '#hero', start: 'top top', end: 'bottom top', scrub: true },
        });

        /* ------------------------------------------------------- 2. journey */
        const stations = q('[data-station]');
        const caption = q('[data-caption]')[0]!;
        const atStation = (i: number) => {
          stations.forEach((s, j) => s.classList.toggle('is-on', j === i));
        };

        const jr = gsap.timeline({
          defaults: { ease: 'none' },
          scrollTrigger: {
            trigger: '#journey',
            start: 'top top',
            end: '+=2800',
            pin: true,
            anticipatePin: 1,
            scrub: 1,
          },
        });
        jr.set('#trip-progress', { drawSVG: '0% 0%' })
          .to(
            '#trip-traveller',
            {
              motionPath: { path: '#trip-path', align: '#trip-path', alignOrigin: [0.5, 0.5], autoRotate: true },
              duration: 3,
            },
            0,
          )
          .to('#trip-progress', { drawSVG: '0% 100%', duration: 3 }, 0)
          .to('#trip-morph', { morphSVG: SHAPE.file, duration: 0.5, ease: 'power2.inOut' }, 1.05)
          .to('#trip-morph', { morphSVG: SHAPE.cloud, duration: 0.5, ease: 'power2.inOut' }, 2.15);

        SAID.forEach((said, i) => {
          const at = i * 0.95;
          jr.call(atStation, [i], at);
          if (i) jr.to(caption, { duration: 0.35, scrambleText: { text: said, chars: 'lowerCase', speed: 0.8 } }, at);
        });

        if (new URLSearchParams(window.location.search).has('path')) {
          MotionPathHelper.create('#trip-traveller', { path: '#trip-path' });
        }

        /* ---------------------------------------------------------- 3. wall
           Thirty-one sheets, walked along rather than counted. The rail is
           dragged by the scroll while the scene is pinned, and each card is
           triggered against that tween rather than against the page - which
           is what `containerAnimation` is for. */
        const wall = q('[data-wall]')[0] as HTMLElement;
        const walk = gsap.to(wall, {
          x: () => -(wall.scrollWidth - window.innerWidth + 40),
          ease: 'none',
          scrollTrigger: {
            trigger: '#sheets',
            start: 'top top',
            end: () => `+=${wall.scrollWidth}`,
            pin: true,
            anticipatePin: 1,
            scrub: 1,
            invalidateOnRefresh: true,
          },
        });
        q('[data-wall-card]').forEach((card) =>
          gsap.from(card, {
            y: 56,
            rotate: -1.5,
            opacity: 0,
            ease: 'power2.out',
            scrollTrigger: {
              trigger: card,
              containerAnimation: walk,
              start: 'left 96%',
              end: 'left 62%',
              scrub: true,
            },
          }),
        );

        /* ------------------------------------------------------ 4. workbook */
        const sheet = gsap.timeline({ scrollTrigger: { trigger: '#workbook', start: 'top 62%' } });
        sheet
          .from(q('.sheet-plate'), { y: 70, rotate: -1.6, opacity: 0, duration: 0.9, ease: 'power3.out' })
          .from(q('.sheet-grid tbody tr'), { opacity: 0, x: -14, stagger: 0.07, duration: 0.4 }, '-=0.5')
          .from(q('.sheet-ring .mark-stroke'), { drawSVG: '0% 0%', duration: 0.8, ease: 'power1.inOut' }, '-=0.1')
          .from(q('.sheet-note'), { opacity: 0, y: 10, rotate: -6, duration: 0.5 }, '-=0.4');

        // The tabs do not fit either, so that rail is a thing you push.
        const tabs = q('.sheet-tabs')[0]!;
        Draggable.create(tabs, {
          type: 'x',
          inertia: true,
          cursor: 'grab',
          activeCursor: 'grabbing',
          edgeResistance: 0.8,
          bounds: { minX: Math.min(0, (tabs.parentElement!.clientWidth - tabs.scrollWidth) | 0), maxX: 0 },
        });

        /* ---------------------------------------------------------- 4. keys */
        const slot = q('[data-slot]')[0]!;
        const out = q('[data-keys-out] span');
        // The person number is in the slot from the start, because the thing
        // worth showing is what it gives you on its own: the same key twice.
        const placed: string[] = ['person'];

        const sayKeys = () => {
          const keys = keysFor(placed);
          out.forEach((el, i) => {
            const twice = keys.filter((k) => k === keys[i]).length > 1;
            gsap.to(el, {
              duration: 0.5,
              scrambleText: { text: keys[i]!, chars: '0123456789_P', speed: 0.7 },
              onComplete: () => el.classList.toggle('is-dupe', twice),
            });
          });
          const keyed = keysFor(placed);
          const solved = !keyed.some((k, i, a) => a.indexOf(k) !== i);
          const hint = q('.keys-hint')[0]!;
          hint.classList.toggle('is-solved', solved);
          gsap.to(hint, {
            duration: 0.6,
            scrambleText: {
              text: solved
                ? 'Every work relationship has a key of its own now, which is what the count was for.'
                : 'Two of those keys are the same, so Fusion would read two work relationships as one.',
              chars: 'lowerCase',
              speed: 0.9,
            },
          });
        };

        const land = (chip: Element) => {
          const id = chip.getAttribute('data-chip')!;
          if (placed.includes(id)) return;
          placed.push(id);
          const state = Flip.getState(chip);
          slot.appendChild(chip);
          chip.classList.add('is-placed');
          gsap.set(chip, { x: 0, y: 0 });
          Flip.from(state, { duration: 0.55, ease: 'power2.inOut', absolute: true });
          slot.classList.add('has-chip');
          gsap.set(q('.keys-tick'), { opacity: 1 });
          gsap.fromTo(
            q('.keys-tick .mark-stroke'),
            { drawSVG: '0% 0%' },
            { drawSVG: '0% 100%', duration: 0.5, ease: 'power1.inOut' },
          );
          sayKeys();
        };

        Draggable.create(q('.keys-floor .key-chip'), {
          type: 'x,y',
          inertia: true,
          bounds: '#keys',
          cursor: 'grab',
          activeCursor: 'grabbing',
          onClick() {
            land(this.target as Element);
          },
          onDragEnd() {
            const chip = this.target as Element;
            if (this.hitTest(slot, '30%')) land(chip);
            else gsap.to(chip, { x: 0, y: 0, duration: 0.5, ease: 'elastic.out(1, 0.6)' });
          },
        });

        gsap.from(q('.key-chip, .keys-slotline, .keys-out'), {
          opacity: 0,
          y: 22,
          stagger: 0.07,
          duration: 0.6,
          scrollTrigger: { trigger: '#keys', start: 'top 62%' },
        });

        /* --------------------------------------------------------- 5. rules */
        const held = q('[data-held]');
        const count = q('[data-count]')[0]!;
        const said = q('[data-count-said]')[0]!;

        ScrollTrigger.create({
          trigger: '#rules',
          start: 'top 55%',
          onEnter: () => {
            gsap.to(count, {
              duration: 1.1,
              scrambleText: { text: '1,281', chars: '0123456789', speed: 0.9 },
              delay: 0.5,
            });
            gsap.to(said, {
              duration: 0.6,
              scrambleText: { text: 'cleared every rule', chars: 'lowerCase', speed: 0.8 },
              delay: 0.8,
            });
            held.forEach((el, i) =>
              gsap.to(el, {
                delay: 0.1 + i * 0.12,
                duration: 1.8,
                opacity: 0,
                physics2D: {
                  velocity: gsap.utils.random(420, 620),
                  angle: gsap.utils.random(-128, -62),
                  gravity: 1400,
                },
                physicsProps: { rotation: { velocity: gsap.utils.random(-320, 320), friction: 0.08 } },
                ease: 'none',
              }),
            );
            gsap.fromTo(
              q('.rules-arrow .mark-stroke'),
              { drawSVG: '0% 0%' },
              { drawSVG: '0% 100%', duration: 0.7, stagger: 0.12, ease: 'power1.inOut', delay: 0.2 },
            );
            gsap.from(q('.rules-note'), { opacity: 0, y: 12, rotate: 5, duration: 0.5, delay: 0.3 });
            gsap.from(q('.rules-after'), { opacity: 0, y: 10, duration: 0.6, delay: 1.4 });
          },
          // Back past it and the records are staged again, so the page can be
          // read twice.
          onLeaveBack: () => {
            gsap.killTweensOf(held);
            gsap.set(held, { clearProps: 'all' });
            count.textContent = '1,284';
            said.textContent = 'records staged';
          },
        });

        /* ---------------------------------------------------------- 6. load */
        const load = gsap.timeline({ scrollTrigger: { trigger: '#load', start: 'top 60%' } });
        load.from(q('.dat-plate'), { y: 60, opacity: 0, duration: 0.8, ease: 'power3.out' });
        q('[data-dat-line]').forEach((line, i) => {
          const text = line.textContent ?? '';
          load.to(
            line,
            { duration: 0.75, scrambleText: { text, chars: 'MERGE|0123456789ABCDEF_', speed: 0.9 } },
            0.25 + i * 0.16,
          );
        });
        load.from(q('[data-reply]'), { opacity: 0, scale: 0.9, duration: 0.5, ease: 'back.out(2)' }, '>-0.1');

        /* ---------------------------------------------------------- 7. kept */
        const grid = q('[data-kept]')[0]!;
        const cards = q('[data-kept-card]');
        grid.classList.add('is-piled');
        ScrollTrigger.create({
          trigger: '#kept',
          start: 'top 58%',
          once: true,
          onEnter: () => {
            const state = Flip.getState(cards);
            grid.classList.remove('is-piled');
            Flip.from(state, { duration: 0.9, stagger: 0.08, ease: 'power3.inOut', absolute: true });
          },
        });

        /* ----------------------------------------------------------- 8. end */
        const end = SplitText.create(q('.end-h'), { type: 'chars,words', aria: 'auto' });
        gsap.from(end.chars, {
          yPercent: 100,
          opacity: 0,
          stagger: 0.03,
          duration: 0.7,
          ease: 'power3.out',
          scrollTrigger: { trigger: '#end', start: 'top 70%' },
        });

        q('.scene-h').forEach((h) => {
          const lines = SplitText.create(h, { type: 'lines', mask: 'lines', aria: 'auto' });
          gsap.from(lines.lines, {
            yPercent: 110,
            opacity: 0,
            stagger: 0.09,
            duration: 0.8,
            ease: 'power3.out',
            scrollTrigger: { trigger: h, start: 'top 82%' },
          });
        });

        gsap.utils.toArray<HTMLElement>(q('.scene-body')).forEach((p) =>
          gsap.from(p, {
            opacity: 0,
            y: 18,
            duration: 0.6,
            scrollTrigger: { trigger: p, start: 'top 85%' },
          }),
        );

        ScrollTrigger.refresh();

        return () => {
          cleanups.forEach((off) => off());
          progress.kill();
          smoother?.kill();
          name.revert();
          end.revert();
        };
      });

      return () => mm.revert();
    },
    { scope: root, dependencies: [enabled], revertOnUpdate: true },
  );
}
