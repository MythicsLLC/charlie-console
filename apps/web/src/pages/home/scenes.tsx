/* The things the product page is made of.
 *
 * Every one of them is the console's own artefact, drawn rather than
 * screenshotted: the customer's sheet with the cell nobody filled in, the key
 * template and the count it names, the records the rules held back, the .dat
 * and the pod's answer. Drawn, so they are right in both themes and at every
 * width, and so motion can take them apart - a screenshot has no rows to
 * throw.
 *
 * The marks are deliberately not straight. A page about somebody's unfinished
 * spreadsheet should look like somebody went at it with a pencil, so the
 * annotations are hand-drawn paths with the wobble left in, drawn on as they
 * are reached (`motion.ts`), and the notes beside them are in a hand.
 */

import type { ReactNode } from 'react';

import { SHAPE } from './shapes';

/* ------------------------------------------------------------------- marks */

/** A loose ring, the way somebody circles the cell that is wrong. Two turns,
 *  neither of them round. */
export function RingMark({ className = '' }: { className?: string }) {
  return (
    <svg className={`mark ${className}`} viewBox="0 0 220 90" fill="none" aria-hidden="true">
      <path
        className="mark-stroke"
        d="M112 8c-28-5-62 1-83 14C7 36 4 57 22 69c20 13 60 16 92 11 27-4 54-14 62-29 7-13-3-26-25-33C130 11 101 7 76 10c-23 3-46 12-55 25"
      />
    </svg>
  );
}

/** An arrow that points at the thing the note is about. */
export function ArrowMark({ className = '' }: { className?: string }) {
  return (
    <svg className={`mark ${className}`} viewBox="0 0 160 120" fill="none" aria-hidden="true">
      <path className="mark-stroke" d="M8 12c34 2 66 18 86 44 10 13 16 30 17 50" />
      <path className="mark-stroke" d="M93 92c6 7 13 13 18 17M130 95c-7 6-12 12-19 14" />
    </svg>
  );
}

/** A line struck through something that is not going anywhere. */
export function StrikeMark({ className = '' }: { className?: string }) {
  return (
    <svg className={`mark ${className}`} viewBox="0 0 300 24" fill="none" aria-hidden="true">
      <path className="mark-stroke" d="M6 16c48-6 98-9 146-8 47 1 95 5 142 12" />
    </svg>
  );
}

/** A tick, drawn fast. */
export function TickMark({ className = '' }: { className?: string }) {
  return (
    <svg className={`mark ${className}`} viewBox="0 0 120 90" fill="none" aria-hidden="true">
      <path className="mark-stroke" d="M10 46c12 10 24 22 32 34 10-28 32-56 66-70" />
    </svg>
  );
}

/** A note in the margin, in a hand, pinned at a slight angle. */
export function Note({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <p className={`hand ${className}`}>{children}</p>;
}

/* ------------------------------------------------------------------ shapes
 *
 * The three states of a load live in `shapes.ts`, because the motion needs
 * them too and a shape defined twice is a shape that drifts. */

/** The morphing mark at the centre of the journey. */
export function JourneyShape() {
  return (
    <svg className="trip-shape" viewBox="0 0 120 120" fill="none" aria-hidden="true">
      <path id="trip-morph" d={SHAPE.grid} />
    </svg>
  );
}

/* ------------------------------------------------------------------ plates */

const SHEET_ROWS = [
  ['100294', 'HIRE', 'Rao', '2026-01-01'],
  ['100294', 'REHIRE', 'Rao', '2026-04-18'],
  ['100318', '', 'Shah', '2026-02-02'],
  ['100401', 'GLB_XFER', 'Okafor', '2026-03-11'],
];

/** The customer's workbook. The tabs are draggable because thirty-one of them
 *  do not fit, and because a sheet of somebody else's data is a thing you push
 *  around with your hand. */
export function SheetPlate() {
  const tabs = ['Worker', 'PersonName', 'PersonAddress', 'PersonEmail', 'PersonPhone', 'WorkRelationship'];
  return (
    <div className="plate sheet-plate">
      <div className="sheet-tabrail">
        <div className="sheet-tabs" data-drag-tabs>
          {tabs.map((t, i) => (
            <span className={i === 0 ? 'is-open' : ''} key={t}>
              {t}
            </span>
          ))}
          <span className="sheet-more">+25 more</span>
        </div>
      </div>
      <table className="sheet-grid">
        <thead>
          <tr>
            {['PersonNumber', 'ActionCode', 'LastName', 'EffectiveStartDate'].map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {SHEET_ROWS.map((row, i) => (
            <tr key={i} className={i === 2 ? 'is-wrong' : ''}>
              {row.map((cell, j) => (
                <td key={j} className={cell ? '' : 'is-empty'}>
                  {cell || ' '}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The key, built by hand.
 *
 * It opens on the thing iterators exist for: a person number alone gives one
 * worker with two work relationships the same key twice, and two rows with
 * the same key are one record. Throw the count in and the duplicate goes
 * away. This is not a toy - it is what `services/transform` does with the
 * same template. */
export function KeysStage() {
  const keys = [
    { key: 'P100294', dupe: true },
    { key: 'P100294', dupe: true },
    { key: 'P100318', dupe: false },
    { key: 'P100401', dupe: false },
  ];
  return (
    <div className="keys-stage">
      <div className="keys-slotline">
        <span className="keys-of">SourceSystemId</span>
        <span className="keys-eq">=</span>
        <span className="keys-slot has-chip" data-slot>
          <span className="keys-slot-hint">throw a chip in here</span>
          <button type="button" className="key-chip is-placed" data-chip="person">
            {'{PersonNumber}'}
          </button>
        </span>
      </div>
      <div className="keys-floor" data-floor>
        <button type="button" className="key-chip" data-chip="iter">
          {'{Iterator:Relationship}'}
        </button>
        <button type="button" className="key-chip" data-chip="merge">
          MERGE
        </button>
      </div>
      <div className="keys-out" data-keys-out>
        {keys.map((k, i) => (
          <span className={k.dupe ? 'is-dupe' : ''} key={i}>
            {k.key}
          </span>
        ))}
      </div>
      <p className="keys-hint">
        Two of those keys are the same, so Fusion would read two work relationships as one. Throw the count in.
      </p>
    </div>
  );
}

/** What the rules did. The three that failed are thrown off the page when the
 *  count lands on them. */
export function RulesStage() {
  const held = [
    { why: 'Hire date before date of birth', who: '100318' },
    { why: 'No legislation code for GB', who: '100401' },
    { why: 'Duplicate assignment number', who: '100294' },
  ];
  return (
    <div className="rules-stage">
      <div className="rules-count">
        <b data-count>1,284</b>
        <span data-count-said>records staged</span>
      </div>
      <p className="rules-after">
        Each one keeps its reason and the record it belongs to, and none of them reaches Oracle.
      </p>
      <ul className="rules-held">
        {held.map((h) => (
          <li className="held" data-held key={h.who}>
            <span className="held-why">{h.why}</span>
            <span className="held-who">{h.who}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The file, and the pod's answer. */
export function DatPlate() {
  const lines = [
    'MERGE|Worker|P100294_1|2026-01-01|HIRE',
    'MERGE|Worker|P100294_2|2026-04-18|REHIRE',
    'MERGE|Worker|P100401_1|2026-03-11|GLB_XFER',
  ];
  return (
    <div className="plate dat-plate">
      <pre className="dat-lines">
        <code>
          <span className="dat-meta" data-dat-line>
            METADATA|Worker|PersonNumber|EffectiveStartDate|ActionCode
          </span>
          {lines.map((l) => (
            <span data-dat-line key={l}>
              {l}
            </span>
          ))}
        </code>
      </pre>
      <div className="dat-reply" data-reply>
        <span className="dat-dot" />
        ACME-UAT accepted 1,281 of 1,281 records
      </div>
    </div>
  );
}

/* ------------------------------------------------------------- the wall
 *
 * Thirty-one sheets is not a number anybody feels. It is a wall you have to
 * walk along, so the page makes you walk along it: the rail below is dragged
 * sideways by the scroll (`motion.ts`), and the components on it are the ones
 * a Worker load actually carries. */

const WALL = [
  { name: 'Worker', rows: '1,284', done: true },
  { name: 'PersonName', rows: '1,284', done: true },
  { name: 'PersonAddress', rows: '1,190', done: true },
  { name: 'PersonEmail', rows: '1,284', done: true },
  { name: 'PersonPhone', rows: '968', done: false },
  { name: 'PersonLegislativeData', rows: '1,284', done: true },
  { name: 'PersonNationalIdentifier', rows: '1,284', done: false },
  { name: 'WorkRelationship', rows: '1,611', done: true },
  { name: 'WorkTerms', rows: '1,611', done: true },
  { name: 'Assignment', rows: '1,842', done: false },
  { name: 'ContractDetails', rows: '402', done: false },
  { name: 'PersonCitizenship', rows: '771', done: false },
];

export function SheetWall() {
  return (
    <div className="wall-rail" data-wall>
      {WALL.map((c) => (
        <article className={c.done ? 'wall-card is-done' : 'wall-card'} data-wall-card key={c.name}>
          <b>{c.name}</b>
          <span className="wall-rows">{c.rows} rows</span>
          <span className="wall-state">{c.done ? 'mapped' : 'waiting on you'}</span>
        </article>
      ))}
      <article className="wall-card is-more" data-wall-card>
        <b>+19 more</b>
        <span className="wall-rows">in this one workbook</span>
      </article>
    </div>
  );
}
