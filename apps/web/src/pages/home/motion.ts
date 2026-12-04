/* The motion of the track.
 *
 * The page is one band of stops read left to right, and the wheel drives it
 * sideways. Everything here hangs off that: the band is pinned, the scroll
 * scrubs one long tween of its `x`, and every stop's own animation is
 * triggered against that tween rather than against the page, which is what
 * `containerAnimation` is for.
 *
 * One rule holds the file together: the resting state is what the CSS already
 * draws, and `.band.is-across` is applied here and nowhere else. With reduced
 * motion asked for, or with this file never running, the same markup is a
 * column, the page reads downward, and nothing is missing or waiting at
 * `opacity: 0` for a scroll that will never come.
 *
 * What each plugin is for, since a page that uses them for their own sake is
 * a showreel and not a product page:
 *
 *   ScrollSmoother   the scroll that drives the track.
 *   ScrollTrigger    the pin, the one long tween, and every stop's entrance
 *                    through `containerAnimation`.
 *   Observer         the arrow keys and a drag, because a page that answers
 *                    only a wheel is a page half the people cannot read.
 *   SplitText        the name a letter at a time, the headings a line.
 *   ScrambleText     text that is resolving: the command at the start, the
 *                    count coming down, the keys rebuilt, the file arriving.
 *   MotionPath       one record's actual route between the four stations.
 *   MorphSVG         the sheet becoming the file becoming the pod.
 *   DrawSVG          the route's live line, and the leader on each note.
 *   PhysicsProps     the spin on them while they go.
 *   Draggable        the sheet's tabs and the key chips.
 *   Inertia          so letting go of either one carries.
 *   Flip             a chip landing in the slot, and the kept list dealt out
 *                    of a pile.
 *   ScrollTo         the two buttons, which have to turn a place on the track
 *                    into a place in the scroll.
 *   MotionPathHelper on `?path=1`, to tune the route without guessing.
 */

import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { CustomBounce } from 'gsap/CustomBounce';
import { CustomEase } from 'gsap/CustomEase';
import { CustomWiggle } from 'gsap/CustomWiggle';
import { Draggable } from 'gsap/Draggable';
import { DrawSVGPlugin } from 'gsap/DrawSVGPlugin';
import { Flip } from 'gsap/Flip';
import { InertiaPlugin } from 'gsap/InertiaPlugin';
import { MorphSVGPlugin } from 'gsap/MorphSVGPlugin';
import { MotionPathHelper } from 'gsap/MotionPathHelper';
import { MotionPathPlugin } from 'gsap/MotionPathPlugin';
import { Observer } from 'gsap/Observer';
import { PhysicsPropsPlugin } from 'gsap/PhysicsPropsPlugin';
import { ScrambleTextPlugin } from 'gsap/ScrambleTextPlugin';
import { ScrollSmoother } from 'gsap/ScrollSmoother';
import { ScrollToPlugin } from 'gsap/ScrollToPlugin';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { SplitText } from 'gsap/SplitText';
import type { RefObject } from 'react';

import { SHAPE } from './shapes';

/* Registered when the page is built rather than when the module is imported:
 * registering ScrollTrigger reaches straight for `window.matchMedia`, and a
 * module that does that on import cannot be imported anywhere there is no
 * browser - a test renderer, say - however little of it is used. */
let registered = false;
function register() {
  if (registered || typeof window === 'undefined') return;
  registered = true;
  gsap.registerPlugin(
    useGSAP,
    ScrollTrigger,
    ScrollSmoother,
    ScrollToPlugin,
    Observer,
    SplitText,
    ScrambleTextPlugin,
    MotionPathPlugin,
    MotionPathHelper,
    MorphSVGPlugin,
    DrawSVGPlugin,
    PhysicsPropsPlugin,
    Draggable,
    InertiaPlugin,
    Flip,
    CustomEase,
    CustomWiggle,
    CustomBounce,
  );
  /* The page's own curves: one for anything that arrives, one shudder for
     a record shoving at a gate that will not open, one for a chip landing. */
  CustomEase.create('run', '0.2, 0.9, 0.25, 1');
  CustomWiggle.create('shudder', { wiggles: 6, type: 'uniform' });
  CustomBounce.create('land', { strength: 0.5, squash: 1.2 });
}

/** What is true of the row at each of the four stations. */
const SAID = [
  'One sheet per component, as the customer typed it.',
  'A key of its own, built from the counts you named.',
  'Held back here, or cleared to go.',
  'Loaded, and Oracle says so in its own words.',
];

/** The keys a slot full of chips would actually produce. The point of the
 *  toy is that it is not one: this is what the transform does. */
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
        const off: Array<() => void> = [];
        const band = q('[data-band]')[0] as HTMLElement;
        const stops = q('[data-stop]') as HTMLElement[];

        /* --------------------------------------------------------- the track
           The band becomes a row here and nowhere else: everything below
           assumes it, and nothing above it does. */
        band.classList.add('is-across');
        const smoother = ScrollSmoother.create({
          wrapper: '#smooth-wrapper',
          content: '#smooth-content',
          smooth: 0.9,
          effects: true,
        });

        const far = () => Math.max(1, band.scrollWidth - window.innerWidth);

        /* ----------------------------------------------------- how far along
           Three things on this page are the same number: how full the meter
           in the strip is, how far the cloth has been carried, and which stop
           the light is on. All three are written from the track's own
           progress, by `along` below, and from nowhere else.

           Not from a second ScrollTrigger on `#rail`. The track pins it, and
           a pinned element's start and end resolve to the same scroll
           position for anything else that measures it - which is why the
           meter in the strip had sat at zero ever since the pin was added. */

        /* The weather (home.css, "the weather"). In the light theme the cloth
           is carried past by the track, a tenth of a window across the whole
           journey - slower than the words on it, so it reads as being behind
           them rather than on the same pane of glass. It trails the scroll a
           little besides, because cloth that arrives exactly when the track
           does reads as painted on it.

           Nothing here asks which theme it is. In the dark one the cloth is
           drawn at zero opacity, so carrying it is carrying nothing: the only
           light there is the pool, and the pool answers to the hand and not to
           the scroll. */
        const cloth = q('[data-cloth]')[0] as HTMLElement | undefined;
        const clothTo = cloth && gsap.quickTo(cloth, 'xPercent', { duration: 1.1, ease: 'power2' });

        /* And which stop the light is on. The stop in the middle of the
           window is at full strength and the rest fall away from it, so
           reading the track feels like carrying a light along it rather than
           panning a camera across a wall. The falloff starts a third of a
           window out and stops well above nothing: a stop half off the side
           of the window is dimmer, never unreadable, and whatever is actually
           being read is at 1.

           Worked out from the scroll rather than from the DOM. A stop's place
           on the band does not change while the band moves, so the measuring
           is done once here and again only when ScrollTrigger re-measures
           everything; a rect per stop per frame would be a layout read per
           stop per frame. */
        const glow = stops.map((stop) => gsap.quickSetter(stop, 'opacity'));
        let mids: number[] = [];
        const measure = () => {
          mids = stops.map((stop) => stop.offsetLeft + stop.offsetWidth / 2);
        };
        measure();
        ScrollTrigger.addEventListener('refresh', measure);

        const meter = gsap.quickSetter(q('[data-rail]')[0] as Element, 'scaleX');
        const along = (p: number) => {
          meter(p);
          clothTo?.(5 - p * 10);
          const shift = -far() * p;
          const middle = window.innerWidth / 2;
          stops.forEach((_, i) => {
            const away = Math.abs(mids[i]! + shift - middle) / window.innerWidth;
            glow[i]!(gsap.utils.clamp(0.72, 1, 1.26 - away * 0.72));
          });
        };
        off.push(() => {
          ScrollTrigger.removeEventListener('refresh', measure);
          /* A quickSetter writes to the style and is not a tween, so neither
             the matchMedia revert nor the GSAP context takes these back. */
          gsap.set(stops, { clearProps: 'opacity' });
        });

        const drive = gsap.to(band, {
          x: () => -far(),
          ease: 'none',
          scrollTrigger: {
            trigger: '#rail',
            start: 'top top',
            end: () => `+=${far()}`,
            pin: true,
            scrub: 0.6,
            anticipatePin: 1,
            invalidateOnRefresh: true,
            onUpdate: (self) => along(self.progress),
            // Also on every refresh, so the resting state is lit before
            // anybody scrolls and stays right across a resize.
            onRefresh: (self) => along(self.progress),
          },
        });
        const track = drive.scrollTrigger!;

        /** Where in the scroll a given place on the band sits. Everything
         *  that moves the page needs this: a stop is a position in x, and
         *  the scroll is a position in y. */
        const scrollFor = (x: number) => track.start + gsap.utils.clamp(0, 1, x / far()) * (track.end - track.start);
        const goTo = (el: HTMLElement) => {
          const y = scrollFor(el.offsetLeft - 1);
          if (smoother) smoother.scrollTo(y, true);
          else gsap.to(window, { duration: 1, scrollTo: { y }, ease: 'run' });
        };

        q('[data-goto]').forEach((btn) => {
          const onClick = () => {
            const want = scope.querySelector(btn.getAttribute('data-goto')!) as HTMLElement | null;
            if (want) goTo(want);
          };
          btn.addEventListener('click', onClick);
          off.push(() => btn.removeEventListener('click', onClick));
        });

        /* The arrow keys walk the track and a drag pushes it, because a page
           that answers only a wheel is a page half the people cannot read. */
        let at = 0;
        const step = (by: number) => goTo(stops[gsap.utils.clamp(0, stops.length - 1, at + by)]!);
        const push = Observer.create({
          type: 'pointer,touch',
          dragMinimum: 10,
          // Not the two things on the track that are themselves dragged. A
          // chip carried towards its slot, or the rail of tabs pushed along,
          // would otherwise take the whole track with it and arrive at a
          // slot that has moved.
          ignore: '.chip, .tabs',
          onDrag: (self) => window.scrollBy(0, -self.deltaX * 1.6),
        });
        const onKey = (e: KeyboardEvent) => {
          if (e.key === 'ArrowRight' || e.key === 'PageDown') step(1);
          else if (e.key === 'ArrowLeft' || e.key === 'PageUp') step(-1);
          else return;
          e.preventDefault();
        };
        window.addEventListener('keydown', onKey);
        off.push(() => {
          push.kill();
          window.removeEventListener('keydown', onKey);
        });

        /* ---------------------------------------------------------- the strip
           Which stop you are at. How far along you are is written with the
           rest of the track's progress, above. */
        const atLabel = q('[data-at]')[0]!;
        const saidLabel = q('[data-said-at]')[0]!;
        stops.forEach((stop, i) => {
          const head = stop.querySelector('.stop-head')!;
          const no = head.querySelector('.no')?.textContent ?? '';
          const name = head.querySelector('b')?.textContent ?? '';
          const said = head.querySelector('.fill')?.textContent ?? '';
          ScrollTrigger.create({
            trigger: stop,
            containerAnimation: drive,
            start: 'left 60%',
            end: 'right 40%',
            onToggle: (self) => {
              if (!self.isActive) return;
              at = i;
              atLabel.textContent = `${no} ${name}`;
              gsap.to(saidLabel, {
                duration: 0.35,
                scrambleText: { text: said, chars: 'lowerCase', speed: 0.9 },
              });
            },
          });
        });

        /* --------------------------------------------------------- the stops
           One entrance, written once: a stop's parts wipe up as it arrives.
           Nothing bounces and nothing tilts - the track is already moving. */
        stops.forEach((stop) => {
          const bits = stop.querySelectorAll(
            ':scope > h2, :scope > p, :scope > .go, :scope > ul, :scope > table, :scope > .tabrail, :scope > .file, :scope > .slot-line, :scope > .floor, :scope > .keys, :scope > .count, :scope > .held-list, :scope > svg, :scope > .stations',
          );
          gsap.from(bits, {
            y: 26,
            opacity: 0,
            duration: 0.7,
            stagger: 0.06,
            ease: 'run',
            /* Held back: a `from` with a ScrollTrigger writes its start state
               as soon as it is built, and a stop that is already on screen
               when the track is measured has nothing left to cross, so that
               start state - opacity 0 - is all anybody ever sees. */
            immediateRender: false,
            scrollTrigger: { trigger: stop, containerAnimation: drive, start: 'left 88%' },
          });
        });

        /* ---------------------------------------------------------- the depth
           The words of a stop travel with the band. The thing the stop is
           showing - the sheet, the wall of tabs, the route, the file - travels
           a little less far, so it sits behind them rather than on the same
           pane of glass, and the track has a near and a far instead of one
           plane sliding past.

           It is zero at the middle of the crossing, which is the moment the
           stop is centred and being read: the composition is the one the CSS
           lays out, and the depth is only ever in the arriving and the
           leaving. */
        const SCENE =
          ':scope > svg, :scope > table, :scope > ul, :scope > .wall, :scope > .file, :scope > .keys, :scope > .floor, :scope > .held-list, :scope > .tabrail, :scope > .count, :scope > .stations';
        stops.forEach((stop) => {
          const scene = stop.querySelectorAll(SCENE);
          if (!scene.length) return;
          gsap.fromTo(
            scene,
            { x: -22 },
            {
              x: 22,
              ease: 'none',
              immediateRender: false,
              scrollTrigger: {
                trigger: stop,
                containerAnimation: drive,
                start: 'left right',
                end: 'right left',
                scrub: true,
              },
            },
          );
        });

        /* ----------------------------------------------------------- 00 name */
        const name = SplitText.create(q('[data-split-chars]'), { type: 'chars', aria: 'auto' });
        gsap.from(name.chars, {
          yPercent: 108,
          opacity: 0,
          stagger: 0.04,
          duration: 0.8,
          ease: 'run',
          delay: 0.2,
        });
        gsap.to(q('[data-scramble-hero]'), {
          duration: 1.4,
          delay: 0.5,
          scrambleText: {
            text: 'load --from spreadsheet --to pod --keep everything',
            chars: 'lowerCase',
            speed: 0.6,
          },
        });

        /* ------------------------------------------------------- the opening
           A command and its output, typed. It is also the loading state, so
           the first paint is never a blank page. */
        const boot = q('[data-boot]')[0];
        const opening = !sessionStorage.getItem('ap-opened');
        if (boot && opening) {
          sessionStorage.setItem('ap-opened', '1');
          const open = gsap.timeline();
          open
            .to(q('[data-boot-cmd]'), {
              duration: 0.9,
              scrambleText: {
                text: 'charlie open --business-object Worker',
                chars: 'lowerCase',
                speed: 0.7,
                revealDelay: 0.1,
              },
            })
            .to(
              q('[data-boot-out]'),
              {
                duration: 0.6,
                scrambleText: {
                  text: 'reading Worker_Data.xlsx · 31 sheets · 1,284 records',
                  chars: '0123456789.',
                  speed: 0.9,
                },
              },
              '-=0.1',
            )
            .to(boot, { opacity: 0, duration: 0.4, ease: 'run' }, '+=0.3')
            .set(boot, { display: 'none' });
          // Anything at all skips it: nobody should watch a door open twice.
          const skip = Observer.create({
            type: 'wheel,touch,pointer,key',
            onChange: (self) => {
              open.progress(0.88);
              self.kill();
            },
          });
          off.push(() => skip.kill());
        } else if (boot) {
          gsap.set(boot, { display: 'none' });
        }

        /* ---------------------------------------------------------- 02 route */
        const stations = q('[data-station]');
        const caption = q('[data-caption]')[0]!;
        const route = q('#route')[0] as HTMLElement;
        const trip = gsap.timeline({
          defaults: { ease: 'none' },
          scrollTrigger: {
            trigger: route,
            containerAnimation: drive,
            start: 'left 70%',
            end: 'right 30%',
            scrub: true,
          },
        });
        trip
          .set('#trip-progress', { drawSVG: '0% 0%' })
          .to(
            '#trip-traveller',
            {
              motionPath: { path: '#trip-path', align: '#trip-path', alignOrigin: [0.5, 0.5] },
              duration: 4,
            },
            0,
          )
          .to('#trip-progress', { drawSVG: '0% 100%', duration: 4 }, 0);
        SAID.forEach((said, i) => {
          /* Spread over the first three quarters of the scrub, not the whole
             of it: the last station has to be reached while the stop is
             still on screen, or the row never visibly arrives. */
          const when = i * 1;
          trip.call(() => stations.forEach((s, j) => s.classList.toggle('is-on', j === i)), [], when);
          if (i)
            trip.to(caption, { duration: 0.4, scrambleText: { text: said, chars: 'lowerCase', speed: 0.9 } }, when);
        });

        if (new URLSearchParams(window.location.search).has('path')) {
          MotionPathHelper.create('#trip-traveller', { path: '#trip-path' });
        }

        /* ---------------------------------------------------------- 04 sheet */
        const sheet = q('#workbook')[0] as HTMLElement;
        gsap.from(q('.rows tbody tr'), {
          opacity: 0,
          x: -10,
          stagger: 0.06,
          duration: 0.4,
          ease: 'run',
          immediateRender: false,
          scrollTrigger: { trigger: sheet, containerAnimation: drive, start: 'left 70%' },
        });
        gsap.from(q('[data-leader]'), {
          drawSVG: '0% 0%',
          duration: 0.5,
          stagger: 0.08,
          ease: 'power2.inOut',
          immediateRender: false,
          scrollTrigger: { trigger: sheet, containerAnimation: drive, start: 'left 60%' },
        });

        // Thirty-one tabs do not fit either, so that rail is a thing you push.
        const tabs = q('.tabs')[0] as HTMLElement | undefined;
        if (tabs) {
          Draggable.create(tabs, {
            type: 'x',
            inertia: true,
            cursor: 'grab',
            activeCursor: 'grabbing',
            edgeResistance: 0.8,
            bounds: { minX: Math.min(0, tabs.parentElement!.clientWidth - tabs.scrollWidth), maxX: 0 },
          });
        }

        /* ----------------------------------------------------------- 05 keys */
        const slot = q('[data-slot]')[0]!;
        const out = q('[data-keys-out] span');
        // The person number is in the slot from the start, because what is
        // worth showing is what it gives you on its own: the same key twice.
        const placed: string[] = ['person'];

        const sayKeys = () => {
          const keyed = keysFor(placed);
          out.forEach((el, i) => {
            const twice = keyed.filter((k) => k === keyed[i]).length > 1;
            gsap.to(el, {
              duration: 0.45,
              scrambleText: { text: keyed[i]!, chars: '0123456789_P', speed: 0.8 },
              onComplete: () => el.classList.toggle('is-dupe', twice),
            });
          });
          const solved = !keyed.some((k, i, a) => a.indexOf(k) !== i);
          const hint = q('.keys-hint')[0]!;
          hint.classList.toggle('is-solved', solved);
          gsap.to(hint, {
            duration: 0.55,
            scrambleText: {
              text: solved
                ? 'Every work relationship has a key of its own now, which is what the count was for.'
                : 'Two of those keys are the same, so Fusion would read two work relationships as one.',
              chars: 'lowerCase',
              speed: 0.9,
            },
          });
        };

        /* A chip is carried into the slot by Flip, and the squash it lands
           with is hung on the end of Flip's own timeline rather than started
           beside it. Both write the chip's transform, and a second tween
           started alongside this one holds the x and y it read when it began
           - which is the offset Flip starts from. The chip would finish its
           squash back where it was picked up, sitting beside the slot with
           the keys already rebuilt. One transform, one owner, here too. */
        const land = (chip: Element) => {
          const id = chip.getAttribute('data-chip')!;
          if (placed.includes(id)) return;
          placed.push(id);
          const state = Flip.getState(chip);
          slot.appendChild(chip);
          chip.classList.add('is-placed');
          gsap.set(chip, { x: 0, y: 0 });
          Flip.from(state, { duration: 0.5, ease: 'run', absolute: true }).fromTo(
            chip,
            { scaleY: 1.14 },
            { scaleY: 1, duration: 0.6, ease: 'land', immediateRender: false },
          );
          sayKeys();
        };

        Draggable.create(q('.floor .chip'), {
          type: 'x,y',
          // No throw. Let go of a chip and it is either caught by the slot or
          // put back, and both of those move it: a throw still gliding is the
          // same two owners again, and it won the last tick every time.
          bounds: '#keys',
          cursor: 'grab',
          activeCursor: 'grabbing',
          onClick() {
            land(this.target as Element);
          },
          onDragEnd() {
            const chip = this.target as Element;
            if (this.hitTest(slot, '30%')) land(chip);
            else gsap.to(chip, { x: 0, y: 0, duration: 0.45, ease: 'run' });
          },
        });

        /* ---------------------------------------------------------- 06 rules
           What the rules do to a record they will not pass: it lurches at the
           gate, a bar is drawn across it, and it stays. It is not thrown off
           the page. The copy under this list says each one keeps its reason
           and the record it belongs to, and a record flung into the margin
           keeps neither - it also left a hole in the stop the size of the
           three rows that used to be there. */
        const held = q('[data-held]');
        const bars = q('[data-bar]');
        /* Not `[data-x]`: dynaura puts that on its own root, on this very
           page. Anything this page hangs a selector on says whose it is. */
        const xs = q('[data-held-mark]');
        const count = q('[data-count]')[0]!;
        const said = q('[data-count-said]')[0]!;
        ScrollTrigger.create({
          trigger: q('#rules')[0]!,
          containerAnimation: drive,
          start: 'left 55%',
          onEnter: () => {
            gsap.to(count, {
              duration: 1,
              delay: 0.4,
              scrambleText: { text: '1,281', chars: '0123456789', speed: 0.9 },
            });
            gsap.to(said, {
              duration: 0.5,
              delay: 0.7,
              scrambleText: { text: 'cleared every rule', chars: 'lowerCase', speed: 0.9 },
            });
            /* A shove at the gate that goes nowhere: a wiggle ease ends
               where it began, so each row ends at the x it started from. */
            gsap.fromTo(held, { x: 0 }, { x: 10, duration: 0.5, ease: 'shudder', stagger: 0.14 });
            /* Both of these rest drawn and rest full size, so the stylesheet
               alone shows what the rules decided. They are animated from
               nothing, which is why neither renders until it runs. */
            gsap.fromTo(
              bars,
              { scaleX: 0 },
              { scaleX: 1, duration: 0.55, ease: 'run', stagger: 0.14, delay: 0.12, immediateRender: false },
            );
            gsap.fromTo(
              xs,
              { scale: 0 },
              { scale: 1, duration: 0.6, ease: 'land', stagger: 0.14, delay: 0.1, immediateRender: false },
            );
          },
          // Back past it and the records are staged again, so the track can
          // be read twice.
          onLeaveBack: () => {
            const all = [...held, ...bars, ...xs];
            gsap.killTweensOf(all);
            gsap.set(all, { clearProps: 'all' });
            count.textContent = '1,284';
            said.textContent = 'records staged';
          },
        });

        /* ----------------------------------------------------------- 07 file */
        const load = q('#load')[0] as HTMLElement;
        const file = gsap.timeline({
          scrollTrigger: { trigger: load, containerAnimation: drive, start: 'left 65%' },
        });
        q('[data-dat-line]').forEach((line, i) => {
          const text = line.textContent ?? '';
          file.to(
            line,
            { duration: 0.6, scrambleText: { text, chars: 'MERGE|0123456789ABCDEF_', speed: 0.9 } },
            0.1 + i * 0.14,
          );
        });
        // The sheet becomes the file becomes the pod, at the one stop on the
        // track where all three have been seen.
        const morph = gsap.timeline({
          scrollTrigger: {
            trigger: load,
            containerAnimation: drive,
            start: 'left 80%',
            end: 'right 20%',
            scrub: true,
          },
        });
        morph
          .to('#trip-morph', { morphSVG: SHAPE.file, duration: 1, ease: 'run' })
          .to('#trip-morph', { morphSVG: SHAPE.cloud, duration: 1, ease: 'run' }, '+=0.4');

        /* ----------------------------------------------------------- 08 kept */
        const kept = q('[data-kept]')[0]!;
        const cards = q('[data-kept-card]');
        kept.classList.add('is-piled');
        ScrollTrigger.create({
          trigger: q('#kept')[0]!,
          containerAnimation: drive,
          start: 'left 62%',
          once: true,
          onEnter: () => {
            const state = Flip.getState(cards);
            kept.classList.remove('is-piled');
            Flip.from(state, { duration: 0.8, stagger: 0.07, ease: 'run', absolute: true });
          },
        });

        /* -------------------------------------------------------- the headings
           A line at a time, which is the only thing on this page that happens
           more than once. */
        const splits: SplitText[] = [];
        q('[data-split-lines]').forEach((h) => {
          const lines = SplitText.create(h, { type: 'lines', mask: 'lines', aria: 'auto' });
          splits.push(lines);
          gsap.from(lines.lines, {
            yPercent: 110,
            duration: 0.7,
            stagger: 0.08,
            ease: 'run',
            immediateRender: false,
            scrollTrigger: {
              trigger: h.closest('[data-stop]') as HTMLElement,
              containerAnimation: drive,
              start: 'left 85%',
            },
          });
        });

        /* --------------------------------------------------------- the pointer
           Everything the hand carries, on one listener, because they are all
           the same hand. A caret a character wide; the pool on the field; and
           in the dark theme the torch that reveals what the field is holding
           (home.css, "the torch").

           Three distances, three lags, and that is the whole of why it reads
           as a held light rather than a circle that follows the mouse:

             caret  0.22s   as good as on the hand
             core   0.32s   the hot centre, just behind it
             pool   1.10s   the haze on the field, strung out behind that

           Move quickly and they separate into a comet; stop and they gather.
           No velocity is measured anywhere to get that - it falls out of
           three eases of different lengths chasing one number, which is the
           kind that does not jitter and has nothing to tune.

           Every layer moves from where the stylesheet rests it rather than to
           where the pointer is, which is why these are offsets. Nothing here
           asks which theme it is: in the light one the beam and the torch are
           drawn at zero opacity, so moving them is moving nothing - and in
           the dark one the cloth is, so the lean below is nothing there. One
           hand, both weathers, no branch. */
        if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
          const caret = q('[data-cursor]')[0]!;
          const beam = q('[data-beam]')[0] as HTMLElement | undefined;
          const core = q('[data-core]')[0] as HTMLElement | undefined;
          const ruling = q('[data-ruling]')[0] as HTMLElement | undefined;
          const torch = q('.torch')[0] as HTMLElement | undefined;
          const toX = gsap.quickTo(caret, 'x', { duration: 0.22, ease: 'power3' });
          const toY = gsap.quickTo(caret, 'y', { duration: 0.22, ease: 'power3' });
          const coreX = core && gsap.quickTo(core, 'x', { duration: 0.32, ease: 'power3' });
          const coreY = core && gsap.quickTo(core, 'y', { duration: 0.32, ease: 'power3' });
          const lampX = beam && gsap.quickTo(beam, 'x', { duration: 1.1, ease: 'power3' });
          const lampY = beam && gsap.quickTo(beam, 'y', { duration: 1.1, ease: 'power3' });
          /* The ruling is on the field, not on the light. It is a child of the
             core so that the core's mask shapes it, which means the core
             carries it about - so it is moved back by exactly what the core is
             moved forward, on the same duration and the same ease, and it
             tracks tick for tick and stays where the field put it. */
          const ruleX = ruling && gsap.quickTo(ruling, 'x', { duration: 0.32, ease: 'power3' });
          const ruleY = ruling && gsap.quickTo(ruling, 'y', { duration: 0.32, ease: 'power3' });
          /* And the cloth leans under the hand: a couple of percent, slower
             than anything else on the page, and on the axis the track does not
             carry it along - so the lean and the journey never write the same
             number twice. */
          const lean = cloth && gsap.quickTo(cloth, 'yPercent', { duration: 1.6, ease: 'power2' });
          const move = (e: PointerEvent) => {
            caret.classList.add('is-on');
            /* Not before a hand has been seen. Somebody reading with the
               keyboard, or who has not touched the mouse yet, gets the page
               and no beam resting in the middle of it. */
            torch?.style.setProperty('--k-torch', '1');
            const dx = e.clientX - window.innerWidth / 2;
            const dy = e.clientY - window.innerHeight * 0.4;
            toX(e.clientX);
            toY(e.clientY);
            coreX?.(dx);
            coreY?.(dy);
            ruleX?.(-dx);
            ruleY?.(-dy);
            lampX?.(dx);
            lampY?.(dy);
            lean?.((e.clientY / window.innerHeight - 0.5) * -3.2);
          };
          window.addEventListener('pointermove', move, { passive: true });
          off.push(() => {
            window.removeEventListener('pointermove', move);
            torch?.style.removeProperty('--k-torch');
          });
        }

        ScrollTrigger.refresh();

        return () => {
          off.forEach((fn) => fn());
          smoother?.kill();
          name.revert();
          splits.forEach((s) => s.revert());
          band.classList.remove('is-across');
        };
      });

      return () => mm.revert();
    },
    { scope: root, dependencies: [enabled], revertOnUpdate: true },
  );
}
