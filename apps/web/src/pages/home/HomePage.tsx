/* The product page, at `/`: eight full screens about what happens to one row
 * of somebody's spreadsheet.
 *
 * Signed in, this address still means "take me to my home page" - the
 * redirect below is the whole of that. Signed out it is this, and it is the
 * only page in the app that renders without the shell and without a `me`.
 *
 * The console holds its own scroll, because `body` is `overflow: hidden` and
 * the shell owns the scroll area everywhere else. This page gives the
 * document its scroll back for as long as it is mounted (`body.ap-free`),
 * because ScrollSmoother and every pinned scene want the real one.
 *
 * The motion lives next door in `motion.ts`, and every resting state here is
 * the one the CSS already draws: with reduced motion asked for, or with the
 * script gone, this is a long, plain, readable page and nothing is missing.
 */

import { useLayoutEffect, useRef } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';

import { useMe } from '../../api/auth';
import { BrandLogo } from '../../app/BrandLogo';
import { homeFor } from '../../app/pages';
import { useHomeMotion } from './motion';
import { KEPT } from './shapes';
import {
  ArrowMark,
  DatPlate,
  JourneyShape,
  KeysStage,
  Note,
  RingMark,
  RulesStage,
  SheetPlate,
  SheetWall,
  StrikeMark,
  TickMark,
} from './scenes';

/** The four places a row passes through, named the way the console names
 *  them, and what is true of the row at each one. */
const STATIONS = [
  { name: 'Workbook', said: 'One sheet per component, as the customer typed it.' },
  { name: 'Source keys', said: 'A key of its own, built from the counts you named.' },
  { name: 'Rules', said: 'Held back here, or cleared to go.' },
  { name: 'Pod', said: 'Loaded, and Oracle says so in its own words.' },
];

/** What the page is doing before it can be read: the console's own
 *  near-black, the wordmark, and a METADATA line that resolves out of noise.
 *  It is the loading state and the opening of the page, which is one thing
 *  and should look like one thing. */
function Curtain() {
  return (
    <div className="ap-curtain is-on" data-curtain aria-hidden="true">
      <div className="curtain-in">
        <span className="curtain-mark" data-curtain-mark>
          <BrandLogo />
        </span>
        <p className="curtain-line mono" data-curtain-line>
          METADATA|Worker|PersonNumber|EffectiveStartDate|ActionCode
        </p>
        <span className="curtain-bar" data-curtain-bar>
          <i />
        </span>
      </div>
    </div>
  );
}

export function HomePage() {
  const me = useMe();
  const root = useRef<HTMLDivElement>(null);
  const [params] = useSearchParams();
  /* Signed in, `/` means the role's home page and always has. But the people
     who own this page are signed in all day, and a front door nobody who
     works here can look at is a front door nobody fixes: `/?look` opens it
     anyway, and says so in the bar rather than pretending. */
  const looking = params.has('look');
  const shown = !me.isPending && (!me.data || looking);

  /* The document scrolls again while this page is up, and only while it is:
     the shell goes back to owning the scroll the moment somebody signs in. */
  useLayoutEffect(() => {
    if (!shown) return;
    document.body.classList.add('ap-free');
    return () => document.body.classList.remove('ap-free');
  }, [shown]);

  useHomeMotion(root, shown);

  /* With reduced motion nothing in `motion.ts` runs, so the curtain would
     stand there over the page for ever. It is an opening, not a gate: when
     there is no opening to play, it is simply not there. */
  const still = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // The curtain *is* the wait. Rendering a spinner first and the curtain
  // after would open the page twice, the first time on a white screen.
  if (me.isPending) return <Curtain />;
  if (me.data && !looking) return <Navigate to={homeFor(me.data.role)} replace />;

  return (
    <div ref={root}>
      {/* Fixed chrome lives outside the smooth wrapper, which is where
          ScrollSmoother needs it to be.

          The three layers below are the weather: a light that takes the
          colour of whatever scene you are in, the grain that keeps a flat
          screen from looking like one, and - on a pointer, once a session -
          the curtain the page opens with. None of them are content, so none
          of them are in the document twice: `aria-hidden` throughout. */}
      <div className="ap-atmos" data-atmos aria-hidden="true">
        <i data-glow />
      </div>
      <div className="ap-grain" aria-hidden="true" />
      {/* Fan-fold: the sprocket holes down both edges of the paper. */}
      <div className="ap-edge is-left" aria-hidden="true" />
      <div className="ap-edge is-right" aria-hidden="true" />
      {!still && <Curtain />}
      <span className="ap-cursor" data-cursor aria-hidden="true" />

      <header className="ap-bar" data-bar>
        <span className="ap-bar-brand">
          <BrandLogo />
          <span className="ap-bar-name">Charlie</span>
        </span>
        {me.data ? (
          <Link className="ap-signin" to={homeFor(me.data.role)}>
            You are signed in — back to the console
          </Link>
        ) : (
          <Link className="ap-signin" to="/login">
            Sign in
          </Link>
        )}
      </header>
      <div className="ap-rail" aria-hidden="true">
        <i data-rail />
      </div>

      <div id="smooth-wrapper">
        <div id="smooth-content">
          <main className="ap">
            {/* ------------------------------------------------- 1. the name */}
            <section className="scene is-hero" id="hero">
              <div className="hero-field" aria-hidden="true" data-speed="0.85" />
              <h1 className="hero-name" data-split-chars>
                Charlie
              </h1>
              <div className="hero-under" aria-hidden="true">
                <StrikeMark className="mark-under" />
              </div>
              <p className="hero-tagline" data-split-lines>
                Oracle HCM data, loaded right.
              </p>
              <p className="hero-lede">
                A customer’s spreadsheet goes in. A validated HDL file lands in your pod. Every row, every rule and
                every word Oracle says back is kept.
              </p>
              <p className="hero-dat mono" data-scramble-hero>
                MERGE|Worker|P100294_1|2026-01-01|HIRE
              </p>
              <div className="hero-actions">
                <Link className="ap-cta" to="/login">
                  Sign in
                </Link>
                <button type="button" className="ap-quiet" data-goto="#journey">
                  Follow one row through
                </button>
              </div>
              <span className="hero-cue" aria-hidden="true" data-cue>
                scroll
              </span>
            </section>

            {/* ------------------------------------------- 2. the journey */}
            <section className="scene is-journey is-dark" id="journey">
              <div className="trip-head">
                <span className="stage-label">Stage one — the route</span>
                <h2 className="scene-h" data-split-lines>
                  One row, all the way through.
                </h2>
                <p className="trip-caption" data-caption>
                  {STATIONS[0]!.said}
                </p>
              </div>

              <div className="trip-band">
                <JourneyShape />
                <svg className="trip-svg" viewBox="0 0 1200 300" fill="none" aria-hidden="true">
                  <path
                    id="trip-path"
                    className="trip-track"
                    d="M70 236 C 210 236 280 96 430 96 C 580 96 640 216 780 216 C 910 216 1000 76 1130 76"
                  />
                  <path
                    id="trip-progress"
                    className="trip-track is-live"
                    d="M70 236 C 210 236 280 96 430 96 C 580 96 640 216 780 216 C 910 216 1000 76 1130 76"
                  />
                  <g className="trip-stops">
                    <circle cx="70" cy="236" r="7" />
                    <circle cx="430" cy="96" r="7" />
                    <circle cx="780" cy="216" r="7" />
                    <circle cx="1130" cy="76" r="7" />
                  </g>
                  <g id="trip-traveller" className="trip-traveller">
                    <rect x="-34" y="-20" width="68" height="40" rx="9" />
                    <path d="M-20 -6h40M-20 2h28M-20 10h34" />
                  </g>
                </svg>
              </div>

              <ol className="trip-stations">
                {STATIONS.map((s, i) => (
                  <li className={i === 0 ? 'is-on' : ''} data-station key={s.name}>
                    <b>{s.name}</b>
                  </li>
                ))}
              </ol>
            </section>

            {/* ------------------------------------------- 3. the wall */}
            <section className="scene is-wall" id="sheets">
              <div className="wall-head">
                <span className="stage-label">Stage two — the workbook</span>
                <h2 className="scene-h" data-split-lines>
                  Thirty-one sheets. One workbook.
                </h2>
                <p className="scene-body">
                  A Worker load is not one list of people. Keep going — this is what the customer sends, and every one
                  of them has to line up with a component before anything is built.
                </p>
              </div>
              <SheetWall />
            </section>

            {/* ------------------------------------------- 4. the workbook */}
            <section className="scene is-sheet is-split" id="workbook">
              <div className="scene-text">
                <span className="stage-label">Stage three — the sheet</span>
                <h2 className="scene-h" data-split-lines>
                  It starts as somebody’s spreadsheet.
                </h2>
                <p className="scene-body">
                  One workbook for a whole business object, a sheet for each component. Charlie reads it, matches the
                  sheets by name, and says what is missing before anybody maps a single attribute.
                </p>
              </div>
              <div className="sheet-wrap" data-speed="1.06">
                <SheetPlate />
                <span className="sheet-ring" data-mark>
                  <RingMark />
                </span>
                <Note className="sheet-note" data-note>
                  no action code on this one — ask Priya
                </Note>
              </div>
            </section>

            {/* ------------------------------------------------ 4. the keys */}
            <section className="scene is-keys" id="keys">
              <div className="scene-text">
                <span className="stage-label">Stage four — the keys</span>
                <h2 className="scene-h" data-split-lines>
                  Mapped once. Kept for good.
                </h2>
                <p className="scene-body">
                  Attributes, flexfields and source keys live with the workspace instead of in somebody’s notes. Name a
                  count of your own — a work relationship, an assignment — and every key built from it follows the
                  customer’s codes. Throw a chip into the slot and watch the keys change.
                </p>
              </div>
              <KeysStage />
              <span className="keys-tick" data-mark>
                <TickMark />
              </span>
            </section>

            {/* ----------------------------------------------- 5. the rules */}
            <section className="scene is-rules is-dark" id="rules">
              <div className="scene-text">
                <span className="stage-label">Stage five — the rules</span>
                <h2 className="scene-h" data-split-lines>
                  Nothing leaves until your rules say so.
                </h2>
                <p className="scene-body">
                  Your SQL runs against the staged rows in a sandbox. A record that fails is held back and listed with
                  the reason — in the console, before a single line is sent to Oracle.
                </p>
              </div>
              <RulesStage />
              <Note className="rules-note" data-note>
                three of these are going nowhere
              </Note>
              <span className="rules-arrow" data-mark>
                <ArrowMark />
              </span>
            </section>

            {/* ------------------------------------------------ 6. the load */}
            <section className="scene is-load is-dark is-split" id="load">
              <div className="scene-text">
                <span className="stage-label">Stage six — the load</span>
                <h2 className="scene-h" data-split-lines>
                  Loaded, in Oracle’s own words.
                </h2>
                <p className="scene-body">
                  The file goes up, the pod answers, and the answer is kept: content id, request id, and every message
                  against the record it belongs to.
                </p>
              </div>
              <DatPlate />
            </section>

            {/* ------------------------------------------------ 7. what stays */}
            <section className="scene is-kept" id="kept">
              <div className="scene-text">
                <span className="stage-label">Afterwards</span>
                <h2 className="scene-h" data-split-lines>
                  Somebody will ask in March.
                </h2>
                <p className="scene-body">
                  A finished load takes the customer’s records out of the database and leaves the evidence behind.
                </p>
              </div>
              <ul className="kept-grid" data-kept aria-label="What a load goes through">
                {KEPT.map((k) => (
                  <li data-kept-card key={k.what}>
                    <b>{k.what}</b>
                    <span>{k.said}</span>
                  </li>
                ))}
              </ul>
            </section>

            {/* -------------------------------------------------- 8. the way in */}
            <section className="scene is-end" id="end">
              <h2 className="end-h">Pick up a load.</h2>
              <div className="hero-actions">
                <Link className="ap-cta" to="/login">
                  Sign in
                </Link>
                <button type="button" className="ap-quiet" data-goto="#hero">
                  Back to the top
                </button>
              </div>
              <p className="ap-fine">
                Charlie is Mythics’ console for Oracle HCM Data Loader, for the consultants who run a load and the
                customers they run it for. Accounts are made by an administrator — ask your Mythics contact if you need
                one.
              </p>
            </section>
          </main>
        </div>
      </div>
    </div>
  );
}
