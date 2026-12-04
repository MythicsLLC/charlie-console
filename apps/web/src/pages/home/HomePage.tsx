/* The product page, at `/`. It runs sideways.
 *
 * Signed in, this address still means "take me to my home page" - the
 * redirect below is the whole of that, and `/?look` opens the page anyway for
 * the people who work here. Signed out it is this, and it is the only page in
 * the app that renders without the shell and without a `me`.
 *
 * One band, eleven stops, read left to right the way the data goes. The wheel
 * drives it sideways (`motion.ts`); the arrow keys and a drag do too. Without
 * the script - or with reduced motion - `.band.is-across` is never applied,
 * the same markup stacks, and the page reads downward with nothing missing.
 * That is why there is no separate mobile markup and no separate anything:
 * the two directions are one document.
 *
 * The console holds its own scroll (`body` is `overflow: hidden`), so the
 * page takes the document's scroll back while it is mounted.
 */

import { useLayoutEffect, useRef } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';

import { useMe } from '../../api/auth';
import { BrandLogo } from '../../app/BrandLogo';
import { homeFor } from '../../app/pages';
import { useHomeMotion } from './motion';
import { File, Held, Keys, Note, RunShape, Sheet, Wall } from './scenes';
import { KEPT } from './shapes';

/** The four places a row passes through, named the way the console names
 *  them, and what is true of the row at each one. */
const STATIONS = [
  { name: 'workbook', said: 'One sheet per component, as the customer typed it.' },
  { name: 'keys', said: 'A key of its own, built from the counts you named.' },
  { name: 'rules', said: 'Held back here, or cleared to go.' },
  { name: 'pod', said: 'Loaded, and Oracle says so in its own words.' },
];

/** One stop on the track. The head sits on the rule along the top of the
 *  band rather than above the words, so eleven stops read as one run. */
function Stop({
  no,
  name,
  said,
  wide,
  id,
  children,
}: {
  no: string;
  name: string;
  said?: string;
  wide?: boolean;
  id?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={wide ? 'stop is-wide' : 'stop'} id={id} data-stop>
      <header className="stop-head">
        <span className="no">{no}</span>
        <b>{name}</b>
        {said ? <span className="fill">{said}</span> : null}
      </header>
      {children}
    </section>
  );
}

/** The opening: a command and what it prints, typed out. Not a curtain over
 *  the page - the page is what the command printed. */
function Boot() {
  return (
    <div className="boot is-on" data-boot aria-hidden="true">
      <p className="cmd" data-boot-cmd>
        charlie open --business-object Worker
      </p>
      <p className="out" data-boot-out>
        reading Worker_Data.xlsx · 31 sheets · 1,284 records
      </p>
    </div>
  );
}

export function HomePage() {
  const me = useMe();
  const root = useRef<HTMLDivElement>(null);
  const [params] = useSearchParams();
  /* Signed in, `/` means the role's home page and always has. But the people
     who own this page are signed in all day, and a front door nobody who
     works here can look at is a front door nobody fixes. */
  const looking = params.has('look');
  const shown = !me.isPending && (!me.data || looking);

  useLayoutEffect(() => {
    if (!shown) return;
    document.body.classList.add('ap-free');
    return () => document.body.classList.remove('ap-free');
  }, [shown]);

  useHomeMotion(root, shown);

  /* With reduced motion nothing in `motion.ts` runs, so the opening would
     stand there over the page for ever. */
  const still = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (me.isPending) return still ? null : <Boot />;
  if (me.data && !looking) return <Navigate to={homeFor(me.data.role)} replace />;

  return (
    <div ref={root}>
      {!still && <Boot />}
      {/* The light the page is read in (home.css, "the weather"): a torch in
          the dark theme, where the field is pitch and this pool under the
          hand is the only light there is, and silk in the light one, where
          the cloth is carried past by the track and leans under the hand.
          Every layer `motion.ts` moves wraps the one a keyframe moves, so no
          transform has two owners.

          It sits outside `#smooth-wrapper` because ScrollSmoother transforms
          that, and a fixed layer inside a transformed element is fixed to the
          thing being moved rather than to the window. */}
      <div className="sky" aria-hidden="true">
        <span className="sky-cloth" data-cloth>
          <span className="sky-silk">
            <i className="sky-sheen" />
          </span>
        </span>
        <span className="sky-beam" data-beam>
          <i className="sky-glow" />
        </span>
      </div>
      {/* The reveal (home.css, "the torch"). Two masked layers that brighten
          the page behind them rather than paint anything over it, so what the
          beam finds is the page's own colour and the page unlit is still the
          page. It is above the track and below the caret, and it is empty in
          the light theme and until a hand has been seen. */}
      <div className="torch" aria-hidden="true">
        <span className="torch-core" data-core>
          <i className="torch-rule" data-ruling />
        </span>
      </div>
      <span className="caret" data-cursor aria-hidden="true" />

      <div id="smooth-wrapper">
        <div id="smooth-content">
          <main className="ap">
            <div className="rail" id="rail">
              <div className="band" data-band>
                {/* ------------------------------------------------- 00 */}
                <Stop no="00" name="charlie" said="Mythics · HDL console" id="hero">
                  {/* The one h1 on the page. It is the name, and the name is
                      the biggest thing on the track. */}
                  <h1 className="lede-name" data-split-chars>
                    charlie
                  </h1>
                  <p className="lede-said" data-split-lines>
                    Oracle HCM data, loaded right.
                  </p>
                  <p className="lede-cmd" data-scramble-hero>
                    load --from spreadsheet --to pod --keep everything
                  </p>
                  <div className="go">
                    <Link className="go-in" to="/login">
                      Sign in
                    </Link>
                    <button type="button" className="go-on" data-goto="#route">
                      Follow one row
                    </button>
                  </div>
                </Stop>

                {/* ------------------------------------------------- 01 */}
                <Stop no="01" name="the run" said="what this is" id="what">
                  <h2 data-split-lines>A customer’s spreadsheet goes in. A validated HDL file lands in your pod.</h2>
                  <p>
                    Every row, every rule and every word Oracle says back is kept, so a load can still be explained
                    eleven months later. Keep going — the whole of it is on this one track.
                  </p>
                </Stop>

                {/* ------------------------------------------------- 02 */}
                <Stop no="02" name="the route" said="workbook → keys → rules → pod" id="route" wide>
                  <h2 data-split-lines>One row, all the way through.</h2>
                  <svg className="route" viewBox="0 0 900 150" fill="none" aria-hidden="true">
                    <path id="trip-path" className="line" d="M6 120 H240 V80 H460 V96 H690 V34 H894" />
                    <path id="trip-progress" className="line is-live" d="M6 120 H240 V80 H460 V96 H690 V34 H894" />
                    <g>
                      <line className="tick" x1="6" y1="112" x2="6" y2="144" />
                      <line className="tick" x1="240" y1="72" x2="240" y2="144" />
                      <line className="tick" x1="460" y1="88" x2="460" y2="144" />
                      <line className="tick" x1="690" y1="26" x2="690" y2="144" />
                    </g>
                    <g id="trip-traveller" className="car">
                      <rect x="-26" y="-13" width="52" height="26" />
                      <line x1="-16" y1="-3" x2="16" y2="-3" />
                      <line x1="-16" y1="4" x2="4" y2="4" />
                    </g>
                  </svg>
                  <ol className="stations">
                    {STATIONS.map((s, i) => (
                      <li className={i === 0 ? 'is-on' : ''} data-station key={s.name}>
                        {s.name}
                      </li>
                    ))}
                  </ol>
                  <p className="caption" data-caption>
                    {STATIONS[0]!.said}
                  </p>
                </Stop>

                {/* ------------------------------------------------- 03 */}
                <Stop no="03" name="the workbook" said="31 sheets, one file" id="sheets" wide>
                  <h2 data-split-lines>A Worker load is not one list of people.</h2>
                  <Wall />
                </Stop>

                {/* ------------------------------------------------- 04 */}
                <Stop no="04" name="the sheet" said="matched by name" id="workbook" wide>
                  <h2 data-split-lines>It starts as somebody’s spreadsheet.</h2>
                  <Sheet />
                </Stop>

                {/* ------------------------------------------------- 05 */}
                <Stop no="05" name="source keys" said="one key per record" id="keys" wide>
                  <h2 data-split-lines>Mapped once. Kept for good.</h2>
                  <Keys />
                </Stop>

                {/* ------------------------------------------------- 06 */}
                <Stop no="06" name="the rules" said="run in a sandbox" id="rules" wide>
                  <h2 data-split-lines>Nothing leaves until your rules say so.</h2>
                  <Held />
                </Stop>

                {/* ------------------------------------------------- 07 */}
                <Stop no="07" name="the file" said="and what came back" id="load" wide>
                  <h2 data-split-lines>Loaded, in Oracle’s own words.</h2>
                  <File />
                  <RunShape />
                </Stop>

                {/* ------------------------------------------------- 08 */}
                <Stop no="08" name="afterwards" said="kept with the workspace" id="kept">
                  <h2 data-split-lines>Somebody will ask in March.</h2>
                  <ul className="kept" data-kept aria-label="What a load goes through">
                    {KEPT.map((k) => (
                      <li data-kept-card key={k.what}>
                        {k.what}
                        <span>{k.said}</span>
                      </li>
                    ))}
                  </ul>
                </Stop>

                {/* ------------------------------------------------- 09 */}
                <Stop no="09" name="the way in" said="accounts are made by an administrator" id="end">
                  <p className="lede-name" data-end-name>
                    go
                  </p>
                  <p className="lede-said">Pick up a load.</p>
                  <div className="go">
                    <Link className="go-in" to="/login">
                      Sign in
                    </Link>
                    <button type="button" className="go-on" data-goto="#hero">
                      Back to the start
                    </button>
                  </div>
                  <Note>ask your Mythics contact if you need an account</Note>
                </Stop>
              </div>
            </div>
          </main>
        </div>
      </div>

      {/* All the chrome there is. */}
      <div className="strip" data-strip>
        <BrandLogo />
        <span className="at" data-at>
          00 charlie
        </span>
        <span className="said-at" data-said-at>
          Mythics · HDL console
        </span>
        <span className="meter" aria-hidden="true">
          <i data-rail />
        </span>
        {me.data ? <Link to={homeFor(me.data.role)}>back to the console</Link> : <Link to="/login">sign in</Link>}
      </div>
    </div>
  );
}
