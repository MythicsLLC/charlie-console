/* The front door, at `/`.
 *
 * Signed in, this address has always meant "take me to my home page", and it
 * still does - the redirect below is the whole of that. Signed out, it used
 * to mean the login form, which told someone who had landed here nothing
 * about what they had landed on. So: one page that says what the console is
 * for, in the console's own vocabulary, and sends them to sign in.
 *
 * Nothing here is behind the session, and nothing here reads a workspace: it
 * is the only page in the app that renders without the shell and without a
 * `me`. The run it describes - workbook, source keys, validation, the push -
 * is the real journey a component goes through (features/journey), named the
 * way the console names it, so the first thing somebody reads here is the
 * same word they meet inside.
 */

import { Loading } from '@charlie/ui';
import type { ReactNode } from 'react';
import { Link, Navigate } from 'react-router';

import { useMe } from '../api/auth';
import { BrandLogo } from '../app/BrandLogo';
import { homeFor } from '../app/pages';

/** One stage of the load, as the thing it leaves behind rather than a verb:
 *  what you would see in the console at that point. */
const STAGES: Array<{ name: string; detail: ReactNode; said: string; done?: boolean }> = [
  {
    name: 'Workbook',
    detail: 'Worker_Data.xlsx',
    said: 'The customer fills one workbook, with a sheet for each component.',
  },
  {
    name: 'Source keys',
    /* `<wbr>` after the underscore: the template is one word to the browser,
       and with nowhere offered to break it splits mid-token. */
    detail: (
      <>
        {'{PersonNumber}_'}
        <wbr />
        {'{Iterator:Relationship}'}
      </>
    ),
    said: 'Attributes and keys are mapped once and kept with the workspace.',
  },
  {
    name: 'Validation',
    detail: '1,284 records, 3 flagged',
    said: 'Your rules run against the staged rows before anything leaves.',
  },
  {
    name: 'Load',
    detail: 'Worker.dat',
    said: 'Pushed to your pod, with Oracle’s own messages brought back.',
    done: true,
  },
];

export function HomePage() {
  const me = useMe();

  // Known to be signed in: this address means the role's home page, as it
  // always has. Still in flight: nothing is drawn, because drawing the
  // landing page first would flash it at someone who is already signed in.
  if (me.isPending) return <Loading />;
  if (me.data) return <Navigate to={homeFor(me.data.role)} replace />;

  return (
    <div className="home">
      <div className="home-inner">
        <header className="home-top">
          <BrandLogo />
          <Link className="btn btn-primary" to="/login">
            Sign in
          </Link>
        </header>

        <h1 className="home-headline">
          Oracle HCM data,
          <br />
          loaded right.
        </h1>
        <p className="home-lede">
          Charlie takes a customer’s spreadsheet all the way to a validated HDL file and loads it into your pod. Every
          row, every rule and every message Oracle sends back is kept, so a load can be explained months later.
        </p>

        <ol className="home-run" aria-label="What a load goes through">
          {STAGES.map((stage) => (
            <li className={stage.done ? 'home-stage is-done' : 'home-stage'} key={stage.name}>
              <b className="home-stage-name">{stage.name}</b>
              <span className="home-stage-detail mono">{stage.detail}</span>
              <span className="home-stage-said">{stage.said}</span>
            </li>
          ))}
        </ol>

        <footer className="home-foot">
          <p>
            Charlie is for Mythics consultants and the customers they load for. Accounts are made by an administrator —
            ask your Mythics contact if you need one.
          </p>
        </footer>
      </div>
    </div>
  );
}
