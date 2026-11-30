/* The product page, at `/`.
 *
 * Signed in, this address has always meant "take me to my home page", and it
 * still does - the redirect below is the whole of that. Signed out, it used
 * to mean the login form, which told somebody who had landed here nothing
 * about what they had landed on.
 *
 * It is a long page in the manner of a product page: one claim to a screen,
 * each one carried by the thing itself rather than a picture of a person at a
 * laptop. The artefacts drawn here - the sheet, the keys, the flagged count,
 * the .dat and Oracle's reply - are the real ones, named the way the console
 * names them, so the first word somebody reads here is the word they meet
 * inside.
 *
 * Nothing is behind the session and nothing reads a workspace: this is the
 * only page in the app that renders without the shell and without a `me`. It
 * owns its own scroll, because `body` is `overflow: hidden` and the shell is
 * what normally holds a scroll area - which also makes it the root the
 * reveals below observe against.
 */

import { Loading } from '@charlie/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate } from 'react-router';

import { useMe } from '../api/auth';
import { BrandLogo } from '../app/BrandLogo';
import { homeFor } from '../app/pages';

/* ------------------------------------------------------------------ motion */

/** Reveals each marked child as it comes into the scroller, once.
 *
 *  The page is long and every section is one idea, so each arrives rather
 *  than being there already - but only the first time, and never on the way
 *  back up: a section that re-animates on every pass is a section nobody can
 *  read. Reduced motion is honoured without a branch here, because base.css
 *  takes every transition down to nothing, which leaves the end state - the
 *  thing visible - exactly as it should be.
 *
 *  `IntersectionObserver` is missing in jsdom, so without it everything is
 *  simply shown: a test renders the page, not the animation. */
function useReveals(scroller: React.RefObject<HTMLDivElement | null>, ready: boolean) {
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const marked = Array.from(root.querySelectorAll<HTMLElement>('.ap-reveal'));
    if (typeof IntersectionObserver === 'undefined') {
      marked.forEach((el) => el.classList.add('is-in'));
      return;
    }
    const seen = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add('is-in');
          seen.unobserve(entry.target);
        }
      },
      // A shade before the bottom edge: the section is read as it settles,
      // not after it has already been looked at.
      { root, threshold: 0.12, rootMargin: '0px 0px -8% 0px' },
    );
    marked.forEach((el) => seen.observe(el));
    return () => seen.disconnect();
    // `ready`, not nothing: the page is not in the document until `me` has
    // answered, and an effect that ran once against a missing scroller would
    // leave every section at the opacity it starts from - which is none.
  }, [scroller, ready]);
}

/* ------------------------------------------------------------- the artefacts
 *
 * Each section is carried by one of these. They are drawn, not screenshotted,
 * so they stay right in both themes and at any width - and they are the
 * console's own shapes, so the page is a look at the product rather than a
 * picture of one. */

/** The customer's workbook: a sheet per component, one of them open. */
function SheetPlate() {
  const rows = [
    ['100294', 'HIRE', 'Rao', '2026-01-01'],
    ['100294', 'REHIRE', 'Rao', '2026-04-18'],
    ['100318', '', 'Shah', '2026-02-02'],
    ['100401', 'GLB_XFER', 'Okafor', '2026-03-11'],
  ];
  return (
    <div className="ap-plate ap-sheet" aria-hidden="true">
      <div className="ap-tabs">
        <span className="is-open">Worker</span>
        <span>PersonName</span>
        <span>PersonAddress</span>
        <span className="ap-tabs-more">+28</span>
      </div>
      <table className="ap-grid">
        <thead>
          <tr>
            <th>PersonNumber</th>
            <th>ActionCode</th>
            <th>LastName</th>
            <th>EffectiveStartDate</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j} className={cell ? '' : 'is-empty'}>
                  {cell || '—'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Source keys: the template, and the counts it is allowed to name. */
function KeysPlate() {
  return (
    <div className="ap-plate ap-keys" aria-hidden="true">
      <div className="ap-keys-line">
        <span className="ap-keys-of">SourceSystemId</span>
        <span className="ap-keys-eq">=</span>
        <span className="ap-keys-template">
          {'{PersonNumber}_'}
          <wbr />
          <em>{'{Iterator:Relationship}'}</em>
        </span>
      </div>
      <div className="ap-keys-said">Relationship counts on ActionCode, and moves on at REHIRE or GLB_XFER.</div>
      <div className="ap-keys-out">
        <span>P100294_1</span>
        <span>P100294_2</span>
        <span>P100318_1</span>
        <span>P100401_1</span>
      </div>
    </div>
  );
}

/** Validation: the count that matters, and what is behind it. */
function RulesPlate() {
  return (
    <div className="ap-plate ap-rules" aria-hidden="true">
      <div className="ap-rules-count">
        <b>3</b>
        <span>records held back</span>
      </div>
      <ul className="ap-rules-list">
        <li>
          <i className="is-flag" />
          Hire date before date of birth<em>100318</em>
        </li>
        <li>
          <i className="is-flag" />
          No legislation code for GB<em>100401</em>
        </li>
        <li>
          <i className="is-flag" />
          Duplicate assignment number<em>100294</em>
        </li>
        <li>
          <i className="is-ok" />
          1,281 records cleared every rule
        </li>
      </ul>
    </div>
  );
}

/** The file, and what Oracle said about it. */
function DatPlate() {
  return (
    <div className="ap-plate ap-dat" aria-hidden="true">
      <pre>
        <code>
          <span className="ap-dat-meta">METADATA|Worker|PersonNumber|EffectiveStartDate|ActionCode</span>
          {'\n'}
          MERGE|Worker|P100294_1|2026-01-01|HIRE{'\n'}
          MERGE|Worker|P100294_2|2026-04-18|REHIRE{'\n'}
          MERGE|Worker|P100401_1|2026-03-11|GLB_XFER
        </code>
      </pre>
      <div className="ap-dat-reply">
        <span className="ap-dot" />
        ACME-UAT accepted 1,281 of 1,281 records
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- sections */

function Section({
  tone,
  heading,
  body,
  children,
}: {
  tone: 'light' | 'dark';
  heading: ReactNode;
  body: string;
  children: ReactNode;
}) {
  return (
    <section className={`ap-section is-${tone}`}>
      <div className="ap-measure">
        <h2 className="ap-h2 ap-reveal">{heading}</h2>
        <p className="ap-body ap-reveal">{body}</p>
      </div>
      <div className="ap-stage ap-reveal">{children}</div>
    </section>
  );
}

/** What the console still holds when somebody asks about a load next year. */
const KEPT = [
  ['The workbook', 'exactly as the customer sent it'],
  ['The .dat', 'with the checksum of what was sent'],
  ['The rules that ran', 'and the records each one held back'],
  ['Oracle’s reply', 'message by message, record by record'],
];

export function HomePage() {
  const me = useMe();
  const scroller = useRef<HTMLDivElement>(null);
  const [lifted, setLifted] = useState(false);
  const [onDark, setOnDark] = useState(false);
  // Drawn only once there is no session to send somebody home with.
  const ready = !me.isPending && !me.data;
  useReveals(scroller, ready);

  /* The bar is a material, not a strip. It thickens once there is content
     behind it, and it takes the colour of whatever is behind it: half the
     page is near-black, and a light wash floating over a dark section reads
     as a grey slab rather than as glass. Measured from the sections'
     rectangles on each scroll, which is cheaper than observing them and is
     already where the scroll handler is. */
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      setLifted(el.scrollTop > 8);
      const dark = Array.from(el.querySelectorAll<HTMLElement>('.ap-section.is-dark'));
      // 24px down: the bar's own middle, so the swap happens as its edge
      // crosses rather than a moment after.
      setOnDark(
        dark.some((sec) => {
          const box = sec.getBoundingClientRect();
          return box.top <= 24 && box.bottom > 24;
        }),
      );
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [ready]);

  // Known to be signed in: this address means the role's home page, as it
  // always has. Still in flight: nothing is drawn, because painting the
  // product page first would flash it at somebody who is already signed in.
  if (me.isPending) return <Loading />;
  if (me.data) return <Navigate to={homeFor(me.data.role)} replace />;

  return (
    <div className="ap" ref={scroller}>
      <header className={`ap-bar${lifted ? ' is-lifted' : ''}${onDark ? ' is-dark' : ''}`}>
        <div className="ap-bar-in">
          <span className="ap-bar-brand">
            <BrandLogo />
            <span className="ap-bar-name">Charlie</span>
          </span>
          <Link className="ap-signin" to="/login">
            Sign in
          </Link>
        </div>
      </header>

      <section className="ap-hero">
        <h1 className="ap-h1 ap-reveal">Charlie</h1>
        <p className="ap-tagline ap-reveal">Oracle HCM data, loaded right.</p>
        <p className="ap-lede ap-reveal">
          A customer’s spreadsheet goes in. A validated HDL file lands in your pod. Every row, every rule and every word
          Oracle says back is kept.
        </p>
        <div className="ap-actions ap-reveal">
          <Link className="ap-cta" to="/login">
            Sign in
          </Link>
          <a className="ap-quiet-link" href="#how">
            See how a load works
          </a>
        </div>
        <div className="ap-hero-stage ap-reveal">
          <DatPlate />
        </div>
      </section>

      <div id="how">
        <Section
          tone="dark"
          heading="It starts as a spreadsheet."
          body="One workbook for a whole business object, with a sheet for each component. Charlie reads it, matches the sheets by name and says what is missing before anybody maps a single attribute."
        >
          <SheetPlate />
        </Section>

        <Section
          tone="light"
          heading={
            <>
              Mapped once.
              <br />
              Kept for good.
            </>
          }
          body="Attributes, flexfields and source keys live with the workspace instead of in somebody’s notes. Name a count of your own — a work relationship, an assignment — and every key built from it follows the customer’s own codes."
        >
          <KeysPlate />
        </Section>

        <Section
          tone="dark"
          heading="Nothing leaves until your rules say so."
          body="Your SQL rules run against the staged rows in a sandbox. A record that fails one is held back and listed with the reason, in the console, before a single line is sent to Oracle."
        >
          <RulesPlate />
        </Section>
      </div>

      <section className="ap-section is-light ap-kept">
        <div className="ap-measure">
          <h2 className="ap-h2 ap-reveal">A load you can explain eleven months later.</h2>
          <p className="ap-body ap-reveal">
            A finished load takes the customer’s records out of the database and leaves the evidence behind.
          </p>
        </div>
        <ul className="ap-kept-list ap-reveal" aria-label="What a load goes through">
          {KEPT.map(([what, said]) => (
            <li key={what}>
              <b>{what}</b>
              <span>{said}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="ap-end">
        <h2 className="ap-h2 ap-reveal">Pick up a load.</h2>
        <div className="ap-actions ap-reveal">
          <Link className="ap-cta" to="/login">
            Sign in
          </Link>
        </div>
        <p className="ap-fine ap-reveal">
          Charlie is Mythics’ console for Oracle HCM Data Loader, for the consultants who run a load and the customers
          they run it for. Accounts are made by an administrator — ask your Mythics contact if you need one.
        </p>
      </section>
    </div>
  );
}
