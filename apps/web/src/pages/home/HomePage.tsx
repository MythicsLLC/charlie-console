/* The product page, at `/`: nine screens about what happens to one row of
 * somebody's spreadsheet, all of them on the same twelve columns.
 *
 * Signed in, this address still means "take me to my home page" - the
 * redirect below is the whole of that, and `/?look` opens the page anyway for
 * the people who work here. Signed out it is this, and it is the only page in
 * the app that renders without the shell and without a `me`.
 *
 * The console holds its own scroll, because `body` is `overflow: hidden` and
 * the shell owns the scroll area everywhere else. This page gives the
 * document its scroll back for as long as it is mounted (`body.ap-free`),
 * because ScrollSmoother and every pinned scene want the real one.
 *
 * Two things about the markup. Every scene is headed the same way - number,
 * name, and a rule across all twelve columns - and nothing here sets a left
 * edge: a block says which columns it spans (`c1-5`, `c6-12`) and the grid
 * does the rest. That is the whole of the alignment, and it is why the grid
 * is drawn on the page rather than asserted in a comment.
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
import { DatPlate, JourneyShape, KeysStage, RulesStage, SheetPlate, SheetWall } from './scenes';
import { KEPT } from './shapes';

/** The four places a row passes through, named the way the console names
 *  them, and what is true of the row at each one. */
const STATIONS = [
  { name: 'Workbook', said: 'One sheet per component, as the customer typed it.' },
  { name: 'Source keys', said: 'A key of its own, built from the counts you named.' },
  { name: 'Rules', said: 'Held back here, or cleared to go.' },
  { name: 'Pod', said: 'Loaded, and Oracle says so in its own words.' },
];

/** The head of a scene: which stage it is, what it is called, and a rule the
 *  full width of the grid. The same three things in the same place on every
 *  screen, which is most of what makes nine screens one page. */
function Head({ no, name, said }: { no: string; name: string; said?: string }) {
  return (
    <div className="c1-12 scene-head">
      <span>{no}</span>
      <b>{name}</b>
      {said ? <span className="fill">{said}</span> : null}
    </div>
  );
}

/** What the page is doing before it can be read, and the way it opens: a line
 *  of a file resolving out of noise, flush to the same margin as everything
 *  else, because this is the page starting - not another page. */
function Curtain() {
  return (
    <div className="ap-curtain is-on" data-curtain aria-hidden="true">
      <div className="curtain-in">
        <span className="curtain-mark" data-curtain-mark>
          <BrandLogo />
        </span>
        <p className="curtain-line" data-curtain-line>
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

  // The curtain *is* the wait. A spinner first and the curtain after would
  // open the page twice, the first time on a blank screen.
  if (me.isPending) return still ? null : <Curtain />;
  if (me.data && !looking) return <Navigate to={homeFor(me.data.role)} replace />;

  return (
    <div ref={root}>
      {/* Fixed layers live outside the smooth wrapper, which is where
          ScrollSmoother needs them. */}
      <div className="ap-atmos" data-atmos aria-hidden="true">
        <i data-glow />
      </div>
      <div className="ap-grain" aria-hidden="true" />
      {/* The grid, drawn: twelve hairlines where the twelve columns are. */}
      <div className="ap-rules" aria-hidden="true">
        <div className="gr">
          {Array.from({ length: 12 }, (_, i) => (
            <span key={i} />
          ))}
        </div>
      </div>
      {!still && <Curtain />}
      <span className="ap-cursor" data-cursor aria-hidden="true" />

      <header className="ap-bar" data-bar>
        <div className="gr">
          <span className="ap-bar-brand">
            <BrandLogo />
            <span className="ap-bar-name">charlie</span>
          </span>
          {me.data ? (
            <Link className="ap-signin" to={homeFor(me.data.role)}>
              back to the console
            </Link>
          ) : (
            <Link className="ap-signin" to="/login">
              sign in
            </Link>
          )}
        </div>
      </header>
      <div className="ap-rail" aria-hidden="true">
        <i data-rail />
      </div>

      <div id="smooth-wrapper">
        <div id="smooth-content">
          <main className="ap">
            {/* ------------------------------------------------- 1. the name */}
            <section className="scene is-hero" id="hero">
              <div className="hero-field" aria-hidden="true" data-speed="0.9" />
              <div className="gr hero-top">
                <span className="c1-6">Mythics · HDL console</span>
              </div>
              <div className="gr">
                <h1 className="c1-12 hero-name" data-split-chars>
                  Charlie
                </h1>
                <div className="c1-12 hero-under" data-under />
                <div className="c1-6">
                  <p className="hero-tagline" data-split-lines>
                    Oracle HCM data, loaded right.
                  </p>
                  <p className="hero-lede">
                    A customer’s spreadsheet goes in. A validated HDL file lands in your pod. Every row, every rule and
                    every word Oracle says back is kept.
                  </p>
                  <div className="hero-actions">
                    <Link className="ap-cta" to="/login">
                      Sign in
                    </Link>
                    <button type="button" className="ap-quiet" data-goto="#journey">
                      Follow one row through
                    </button>
                  </div>
                </div>
                <div className="c7-12">
                  <p className="hero-dat" data-scramble-hero>
                    MERGE|Worker|P100294_1|2026-01-01|HIRE
                  </p>
                </div>
              </div>
              <span className="hero-cue" aria-hidden="true" data-cue>
                scroll
              </span>
            </section>

            {/* --------------------------------------------- 2. the journey */}
            <section className="scene is-journey is-dark" id="journey">
              <div className="gr">
                <Head no="01" name="The route" said="workbook → keys → rules → pod" />
                <div className="c1-6">
                  <h2 className="scene-h" data-split-lines>
                    One row, all the way through.
                  </h2>
                  <p className="trip-caption" data-caption>
                    {STATIONS[0]!.said}
                  </p>
                </div>
                <div className="c7-12">
                  <JourneyShape />
                </div>
                <div className="c1-12 trip-band">
                  <svg className="trip-svg" viewBox="0 0 1200 220" fill="none" aria-hidden="true">
                    <path id="trip-path" className="trip-track" d="M8 180 H300 V120 H600 V150 H900 V40 H1192" />
                    <path
                      id="trip-progress"
                      className="trip-track is-live"
                      d="M8 180 H300 V120 H600 V150 H900 V40 H1192"
                    />
                    <g className="trip-stops">
                      <line x1="8" y1="170" x2="8" y2="212" />
                      <line x1="300" y1="110" x2="300" y2="212" />
                      <line x1="600" y1="140" x2="600" y2="212" />
                      <line x1="900" y1="30" x2="900" y2="212" />
                    </g>
                    <g id="trip-traveller" className="trip-traveller">
                      <rect x="-30" y="-16" width="60" height="32" />
                      <line x1="-18" y1="-4" x2="18" y2="-4" />
                      <line x1="-18" y1="4" x2="6" y2="4" />
                    </g>
                  </svg>
                  <ol className="trip-stations">
                    {STATIONS.map((s, i) => (
                      <li className={i === 0 ? 'is-on' : ''} data-station key={s.name}>
                        <b>{s.name}</b>
                      </li>
                    ))}
                  </ol>
                </div>
              </div>
            </section>

            {/* ------------------------------------------------ 3. the wall */}
            <section className="scene is-wall" id="sheets">
              <div className="gr">
                <Head no="02" name="The workbook" said="31 sheets" />
                <div className="c1-6">
                  <h2 className="scene-h" data-split-lines>
                    Thirty-one sheets. One workbook.
                  </h2>
                  <p className="scene-body">
                    A Worker load is not one list of people. Keep going — this is what the customer sends, and every one
                    of them has to line up with a component before anything is built.
                  </p>
                </div>
              </div>
              <SheetWall />
            </section>

            {/* --------------------------------------------- 4. the workbook */}
            <section className="scene is-sheet" id="workbook">
              <div className="gr">
                <Head no="03" name="The sheet" said="matched by name" />
                <div className="c1-5">
                  <h2 className="scene-h" data-split-lines>
                    It starts as somebody’s spreadsheet.
                  </h2>
                  <p className="scene-body">
                    One workbook for a whole business object, a sheet for each component. Charlie reads it, matches the
                    sheets by name, and says what is missing before anybody maps a single attribute.
                  </p>
                </div>
                <div className="c6-12 scene-stage">
                  <SheetPlate />
                </div>
              </div>
            </section>

            {/* -------------------------------------------------- 5. the keys */}
            <section className="scene is-keys" id="keys">
              <div className="gr">
                <Head no="04" name="Source keys" said="one key per record" />
                <div className="c1-5">
                  <h2 className="scene-h" data-split-lines>
                    Mapped once. Kept for good.
                  </h2>
                  <p className="scene-body">
                    Attributes, flexfields and source keys live with the workspace instead of in somebody’s notes. Name
                    a count of your own — a work relationship, an assignment — and every key built from it follows the
                    customer’s codes.
                  </p>
                </div>
                <div className="c6-12 scene-stage">
                  <KeysStage />
                </div>
              </div>
            </section>

            {/* ------------------------------------------------- 6. the rules */}
            <section className="scene is-rules is-dark" id="rules">
              <div className="gr">
                <Head no="05" name="The rules" said="run in a sandbox" />
                <div className="c1-5">
                  <h2 className="scene-h" data-split-lines>
                    Nothing leaves until your rules say so.
                  </h2>
                  <p className="scene-body">
                    Your SQL runs against the staged rows in a sandbox. A record that fails is held back and listed with
                    the reason — in the console, before a single line is sent to Oracle.
                  </p>
                </div>
                <div className="c6-12 scene-stage">
                  <RulesStage />
                </div>
              </div>
            </section>

            {/* -------------------------------------------------- 7. the load */}
            <section className="scene is-load is-dark" id="load">
              <div className="gr">
                <Head no="06" name="The load" said="and what came back" />
                <div className="c1-5">
                  <h2 className="scene-h" data-split-lines>
                    Loaded, in Oracle’s own words.
                  </h2>
                  <p className="scene-body">
                    The file goes up, the pod answers, and the answer is kept: content id, request id, and every message
                    against the record it belongs to.
                  </p>
                </div>
                <div className="c6-12 scene-stage">
                  <DatPlate />
                </div>
              </div>
            </section>

            {/* ----------------------------------------------- 8. what stays */}
            <section className="scene is-kept" id="kept">
              <div className="gr">
                <Head no="07" name="Afterwards" said="kept with the workspace" />
                <div className="c1-6">
                  <h2 className="scene-h" data-split-lines>
                    Somebody will ask in March.
                  </h2>
                  <p className="scene-body">
                    A finished load takes the customer’s records out of the database and leaves the evidence behind.
                  </p>
                </div>
                <ul className="c1-12 kept-grid" data-kept aria-label="What a load goes through">
                  {KEPT.map((k) => (
                    <li data-kept-card key={k.what}>
                      <b>{k.what}</b>
                      <span>{k.said}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </section>

            {/* --------------------------------------------- 9. the way in */}
            <section className="scene is-end" id="end">
              <div className="gr">
                <Head no="08" name="Charlie" said="Mythics HDL console" />
                <div className="c1-7">
                  <h2 className="end-h">Pick up a load.</h2>
                  <div className="hero-actions">
                    <Link className="ap-cta" to="/login">
                      Sign in
                    </Link>
                    <button type="button" className="ap-quiet" data-goto="#hero">
                      Back to the top
                    </button>
                  </div>
                </div>
                <div className="c7-12">
                  <p className="ap-fine">
                    Charlie is Mythics’ console for Oracle HCM Data Loader, for the consultants who run a load and the
                    customers they run it for. Accounts are made by an administrator — ask your Mythics contact if you
                    need one.
                  </p>
                </div>
              </div>
            </section>
          </main>
        </div>
      </div>
    </div>
  );
}
