/* The front page, at `/`.
 *
 * Signed in, this address still means "take me to my home page" - the
 * redirect below is the whole of that, and `/?look` opens the page anyway for
 * the people who work here. Signed out it is this, and it is the only page in
 * the app that renders without the shell and without a `me`.
 *
 * It is an ordinary page: it scrolls down, the wheel does what the wheel
 * does, every anchor is a real anchor, and nothing is pinned, hijacked or
 * animated into place before it can be read. That is deliberate. The page
 * before this one ran sideways off one long pinned tween, which was a fine
 * thing to look at and a poor thing to use - you could not skim it, land on a
 * section from a link, or read it at all on a keyboard without learning its
 * own shortcuts. An enterprise buyer arrives with a question ("will this hold
 * up in an audit?") and wants to be in and out in ninety seconds.
 *
 * What it is built from: the console's own design tokens, type and borders
 * (`packages/ui/src/styles/tokens.css`), so the front door looks like the
 * product behind it and every colour on it is already measured against WCAG
 * AA by `app/tokens.test.ts`. The page has no palette of its own.
 *
 * Structure, in the order a stranger needs it:
 *
 *   hero          what it is, who it is from, and the way in
 *   how it works  the four stations a row passes through
 *   capabilities  the console's own pages, in their own words
 *   governance    what a finished load leaves behind, and who may see it
 *   roles         which of the three people reading this it is for
 *   faq           the five things that are always asked
 *
 * Motion is in `motion.ts` and is one orchestrated entrance plus a reveal as
 * each section arrives. Every element rests visible: with the script gone, or
 * reduced motion asked for, the page is complete and still.
 *
 * The console holds its own scroll (`body` is `overflow: hidden`), so the
 * page takes the document's scroll back while it is mounted.
 */

import { useLayoutEffect, useRef, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';

import { useMe, type Theme } from '../../api/auth';
import { BrandLogo } from '../../app/BrandLogo';
import { homeFor } from '../../app/pages';
import { applyTheme, effectiveTheme, toggled, useSystemDark } from '../../app/theme';
import { BootSplash } from '../../lib/BootSplash';
import { CAP_ICON } from './capIcons';
import { ASSURANCES, CAPABILITIES, CONTROLS, FAQ, KEPT, NAV, ROLES, STEPS } from './content';
import { useHomeMotion } from './motion';
import { ConsoleFrame, HeldPanel } from './sections';

/* --------------------------------------------------------------- the theme
 *
 * Signed in, the theme is a preference stored with the account and the shell
 * applies it. Nobody reading this page has an account yet, so it follows the
 * operating system and this switch overrides it for the visit. It is here
 * because the page is the only chance to see the product's dark theme before
 * signing in, and because a front door that cannot be turned down is a front
 * door some people read through their fingers.
 *
 * All four pieces of it are the shell's own (`app/theme.ts`): the same
 * `data-theme` attribute, the same arithmetic for what "dark" currently
 * means, the same subscription to the OS. The only thing this adds is where
 * the choice is kept - the tab, for the visit. A display preference on a page
 * nobody has signed into is not worth a cookie banner, and signing in hands
 * the question back to the account, which is where it belongs.
 */
const KEY = 'charlie.home.theme';

function useVisitTheme() {
  /* Read once, as this hook's initial state, rather than in an effect that
     then sets state: the attribute has to be right on the first paint or the
     page flashes the other theme. */
  const [choice, setChoice] = useState<Theme | null>(() => {
    const kept = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(KEY);
    return kept === 'light' || kept === 'dark' ? kept : null;
  });
  const systemDark = useSystemDark();

  /* The one thing this is allowed to do to the world outside React. With no
     choice made `applyTheme` removes the attribute, which is how both this
     page and the console say "follow the operating system". */
  useLayoutEffect(() => applyTheme(choice), [choice]);

  const pick = () => {
    const next = toggled(choice, systemDark);
    sessionStorage.setItem(KEY, next);
    setChoice(next);
  };

  return { dark: effectiveTheme(choice, systemDark) === 'dark', pick };
}

/* ------------------------------------------------------------------- bits */

function SunIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="4.2" />
      <path d="M12 2.6v2.4M12 19v2.4M4.3 4.3l1.7 1.7M18 18l1.7 1.7M2.6 12H5M19 12h2.4M4.3 19.7 6 18M18 6l1.7-1.7" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
      <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
    </svg>
  );
}

/** The eyebrow over every section: an index and a name, set in the mono the
 *  console uses for data. It is how the page says it is about records. */
function Eyebrow({ no, children }: { no: string; children: string }) {
  return (
    <p className="hm-eyebrow">
      <span className="hm-eyebrow-no">{no}</span>
      {children}
    </p>
  );
}

/* ------------------------------------------------------------------- page */

export function HomePage() {
  const me = useMe();
  const root = useRef<HTMLDivElement>(null);
  const [params] = useSearchParams();
  /* Signed in, `/` means the role's home page and always has. But the people
     who own this page are signed in all day, and a front door nobody who
     works here can look at is a front door nobody fixes. */
  const looking = params.has('look');
  const shown = !me.isPending && (!me.data || looking);
  const theme = useVisitTheme();

  useLayoutEffect(() => {
    if (!shown) return;
    document.body.classList.add('hm-open');
    return () => document.body.classList.remove('hm-open');
  }, [shown]);

  useHomeMotion(root, shown);

  if (me.isPending) return <BootSplash label="Opening the console…" />;
  if (me.data && !looking) return <Navigate to={homeFor(me.data.role)} replace />;

  return (
    <div className="hm" ref={root}>
      {/* The light the page is read on (home.css, "the field"): a wash of the
          accent's own tint where the hero is, and the ruled columns under it.
          Two real elements rather than a pair of pseudo-elements, because
          `motion.ts` carries them up the page at different rates for its
          whole length, and a transform on an element is free where a repaint
          of two full-screen gradients every scroll tick is not. */}
      <div className="hm-field" aria-hidden="true">
        <span className="hm-wash" data-wash />
        <span className="hm-rules" data-rules />
      </div>

      {/* First thing in the tab order, and the only way to skip a header and
          a hero with a keyboard. */}
      <a className="hm-skip" href="#main">
        Skip to content
      </a>

      <header className="hm-top" id="top" data-top>
        {/* How far down a long page you are. It is the scroll itself, scrubbed
            rather than eased, so it is never anywhere the scrollbar is not. */}
        <span className="hm-progress" aria-hidden="true">
          <i data-progress />
        </span>
        <div className="hm-top-in">
          <Link className="hm-brand" to="/" aria-label="charlie, by Mythics">
            <BrandLogo />
            <span className="hm-brand-name">charlie</span>
          </Link>

          <nav className="hm-nav" aria-label="Sections of this page">
            {NAV.map((n) => (
              <a href={`#${n.id}`} data-nav={n.id} key={n.id}>
                {n.label}
              </a>
            ))}
          </nav>

          <div className="hm-top-right">
            <button
              type="button"
              className="hm-theme"
              onClick={theme.pick}
              aria-pressed={theme.dark}
              title={theme.dark ? 'Switch to the light theme' : 'Switch to the dark theme'}
            >
              {theme.dark ? <SunIcon /> : <MoonIcon />}
              <span className="hm-sr">{theme.dark ? 'Switch to the light theme' : 'Switch to the dark theme'}</span>
            </button>
            {me.data ? (
              <Link className="btn btn-primary" to={homeFor(me.data.role)}>
                Back to the console
              </Link>
            ) : (
              <Link className="btn btn-primary" to="/login">
                Sign in
              </Link>
            )}
          </div>
        </div>
      </header>

      <main id="main" className="hm-main-col">
        {/* ----------------------------------------------------------- hero */}
        <section className="hm-hero" aria-labelledby="hm-h1">
          <div className="hm-hero-text">
            <p className="hm-kicker" data-rise="1">
              <i className="hm-live" aria-hidden="true" />
              Mythics · Oracle HCM Data Loader console
            </p>
            <h1 id="hm-h1" data-rise="2">
              Oracle HCM data, loaded right the first time.
            </h1>
            <p className="hm-sub" data-rise="3">
              charlie turns a customer’s spreadsheet into a validated HDL file, pushes it to your pod, and keeps every
              record, rule and reply — so a load can still be explained eleven months later.
            </p>
            <div className="hm-cta" data-rise="4">
              <Link className="btn btn-primary hm-btn-lg" to="/login">
                Sign in
              </Link>
              <a className="btn hm-btn-lg" href="#how">
                See how a load works
              </a>
            </div>
            <p className="hm-note" data-rise="5">
              Accounts are created by an administrator and granted per workspace. Ask your Mythics contact if you need
              one.
            </p>
          </div>

          {/* Not in the `data-rise` run with the text: the frame has an
              entrance of its own in `motion.ts`, and two fades on one thing
              only make it murky on the way in. */}
          <div className="hm-hero-shot">
            <ConsoleFrame />
          </div>
        </section>

        {/* ----------------------------------------------------- assurances */}
        <section className="hm-strip" aria-label="What the console guarantees">
          <ul>
            {ASSURANCES.map((a) => (
              <li data-reveal key={a.k}>
                <b>{a.k}</b>
                <span>{a.v}</span>
              </li>
            ))}
          </ul>
        </section>

        {/* ---------------------------------------------------- how it works */}
        <section className="hm-sec" id="how" aria-labelledby="hm-how-h">
          <div className="hm-sec-head" data-reveal>
            <Eyebrow no="01">How it works</Eyebrow>
            <h2 id="hm-how-h">One row, all the way through.</h2>
            <p className="hm-lede">
              A load is the same four stations every time, in the same order, and you can see where any record stopped.
            </p>
          </div>

          {/* The rail is the line the row travels and the dots are the four
              stations on it. `motion.ts` fills the rail as you scroll the
              section and lights each station as the fill reaches it; with no
              script the rail is full and every station is lit, which is the
              finished run and the right thing for a still page to show. */}
          <div className="hm-steps-wrap" data-steps>
            <span className="hm-rail" aria-hidden="true">
              <i data-rail />
            </span>
            <ol className="hm-steps">
              {STEPS.map((s) => (
                <li data-step key={s.no}>
                  <i className="hm-dot" data-dot aria-hidden="true" />
                  <span className="hm-step-no mono" data-step-line>
                    {s.no}
                  </span>
                  <h3 data-step-line>{s.name}</h3>
                  <p className="hm-step-said" data-step-line>
                    {s.said}
                  </p>
                  <p className="hm-step-detail" data-step-line>
                    {s.detail}
                  </p>
                  <p className="hm-step-meta mono" data-step-line>
                    {s.meta}
                  </p>
                </li>
              ))}
            </ol>
          </div>

          <div className="hm-split" data-reveal>
            <div className="hm-split-text">
              <h3>A record that fails is held, not lost.</h3>
              <p>
                Rules run in a sandbox against the staged data before a file is built. Three records failing a check
                does not stop the other 1,281 — and the three keep the rule that stopped them and the record number they
                belong to, so somebody can fix the spreadsheet instead of searching for the problem.
              </p>
              <p className="hm-note">Only approved rules run on a load, and the run records which version ran.</p>
            </div>
            <HeldPanel />
          </div>
        </section>

        {/* --------------------------------------------------- capabilities */}
        <section className="hm-sec" id="capabilities" aria-labelledby="hm-cap-h">
          <div className="hm-sec-head" data-reveal>
            <Eyebrow no="02">Capabilities</Eyebrow>
            <h2 id="hm-cap-h">Everything a load needs, in one console.</h2>
            <p className="hm-lede">
              The catalog, the checks, the environments and the evidence are the same product — not four tools and a
              shared spreadsheet.
            </p>
          </div>

          <ul className="hm-cards">
            {CAPABILITIES.map((c) => {
              const Glyph = CAP_ICON[c.icon]!;
              return (
                <li data-reveal key={c.name}>
                  <span className="hm-card-icon">
                    <Glyph size={20} />
                  </span>
                  <h3>{c.name}</h3>
                  <p>{c.said}</p>
                </li>
              );
            })}
          </ul>
        </section>

        {/* ----------------------------------------------------- governance */}
        <section className="hm-sec hm-sec-band" id="governance" aria-labelledby="hm-gov-h">
          <div className="hm-sec-head" data-reveal>
            <Eyebrow no="03">Governance</Eyebrow>
            <h2 id="hm-gov-h">Somebody will ask in March.</h2>
            <p className="hm-lede">
              Every load leaves the same four things behind, whether it went perfectly or had to be run three times.
            </p>
          </div>

          <ul className="hm-kept">
            {KEPT.map((k) => (
              <li data-reveal key={k.what}>
                <b>{k.what}</b>
                <span>{k.said}</span>
              </li>
            ))}
          </ul>

          <ul className="hm-controls">
            {CONTROLS.map((c) => (
              <li data-reveal key={c.name}>
                <h3>{c.name}</h3>
                <p>{c.said}</p>
              </li>
            ))}
          </ul>
        </section>

        {/* ---------------------------------------------------------- roles */}
        <section className="hm-sec" aria-labelledby="hm-who-h">
          <div className="hm-sec-head" data-reveal>
            <Eyebrow no="04">Who it is for</Eyebrow>
            <h2 id="hm-who-h">Three people, one record of the truth.</h2>
          </div>
          <ul className="hm-roles">
            {ROLES.map((r) => (
              <li data-reveal key={r.role}>
                <h3>{r.role}</h3>
                <p>{r.said}</p>
              </li>
            ))}
          </ul>
        </section>

        {/* ------------------------------------------------------------ faq */}
        <section className="hm-sec" id="faq" aria-labelledby="hm-faq-h">
          <div className="hm-sec-head" data-reveal>
            <Eyebrow no="05">Questions</Eyebrow>
            <h2 id="hm-faq-h">What people ask first.</h2>
          </div>
          {/* `details` rather than a scripted accordion: it opens with a
              keyboard, it is announced correctly, it is findable by the
              browser's own find-in-page, and it works with no script. */}
          <div className="hm-faq">
            {FAQ.map((f, i) => (
              <details data-reveal key={f.q} open={i === 0}>
                <summary>
                  <span>{f.q}</span>
                  <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M3.5 6.5 8 11l4.5-4.5" />
                  </svg>
                </summary>
                <p>{f.a}</p>
              </details>
            ))}
          </div>
        </section>

        {/* ----------------------------------------------------------- end */}
        <section className="hm-end" aria-labelledby="hm-end-h">
          <div data-reveal>
            <h2 id="hm-end-h">Pick up a load.</h2>
            <p>
              If you already have an account, this is the way in. If you do not, your Mythics contact can grant one on
              the workspaces you need.
            </p>
            <div className="hm-cta">
              <Link className="btn btn-primary hm-btn-lg" to="/login">
                Sign in
              </Link>
              <a className="btn hm-btn-lg" href="#top">
                Back to the top
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="hm-foot">
        <div className="hm-foot-in">
          <div className="hm-foot-brand">
            <BrandLogo />
            <p>
              charlie is the HDL console built by Mythics for Oracle HCM implementations. Deployed into your own
              environment.
            </p>
          </div>
          <nav className="hm-foot-nav" aria-label="Footer">
            {NAV.map((n) => (
              <a href={`#${n.id}`} key={n.id}>
                {n.label}
              </a>
            ))}
            <Link to="/login">Sign in</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
