/* The things the page is made of.
 *
 * All of them are the console's own artefacts, drawn rather than
 * screenshotted: the customer's sheet with the cell nobody filled in, the key
 * template and the count it names, the records the rules held back, the file
 * and the pod's answer. Drawn, so they are right in both themes and at every
 * width, and so the motion can take them apart - a screenshot has no rows to
 * throw.
 *
 * Nothing here sets a left edge. Each one fills the columns it is given and
 * no more, which is the only reason the page lines up.
 */

import { SHAPE } from './shapes';

/* -------------------------------------------------------------- annotation */

/** A leader line and a label, the way a drawing is marked up. The line draws
 *  itself as the scene arrives (`motion.ts`), and the label is somebody
 *  speaking - the only voice on the page that is not the product's. */
export function Callout({ children }: { children: string }) {
  return (
    <p className="callout" data-callout>
      <svg viewBox="0 0 130 10" fill="none" aria-hidden="true">
        <path className="mark-stroke" data-leader d="M0 5h120" />
        <path className="mark-stroke" data-leader d="M120 1v8" />
      </svg>
      {children}
    </p>
  );
}

/* ------------------------------------------------------------------ shape */

/** The mark at the head of the route: a grid that becomes a file that
 *  becomes the pod it is sent to. */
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

/** The customer's workbook. The tabs are pushed about by hand, because
 *  thirty-one of them do not fit. */
export function SheetPlate() {
  const tabs = ['Worker', 'PersonName', 'PersonAddress', 'PersonEmail', 'PersonPhone', 'WorkRelationship'];
  return (
    <div className="sheet-wrap">
      <div className="plate sheet-plate">
        <div className="sheet-tabrail">
          <div className="sheet-tabs" data-drag-tabs>
            {tabs.map((t, i) => (
              <span className={i === 0 ? 'is-open' : ''} key={t}>
                {t}
              </span>
            ))}
            <span>+25</span>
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
              <tr key={i}>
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
      <Callout>no action code on 100318 — ask Priya</Callout>
    </div>
  );
}

/** The key, built by hand.
 *
 * It opens on the thing iterators exist for: a person number alone gives one
 * worker with two work relationships the same key twice, and two rows with
 * the same key are one record. Throw the count in and the duplicate goes
 * away. Not a toy - this is what `services/transform` does with the same
 * template. */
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
          <span className="keys-slot-hint">drop a chip here</span>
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
      <span className="keys-tick" aria-hidden="true" />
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
      <p className="rules-note">three held back · 1,281 cleared</p>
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
    <div className="dat-plate">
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
        ACME-UAT accepted 1,281 of 1,281
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------- wall
 *
 * Thirty-one sheets is not a number anybody feels. It is a wall you walk
 * along, so the page makes you walk along it: the rail is dragged sideways by
 * the scroll (`motion.ts`), and the components on it are the ones a Worker
 * load actually carries. */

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
        <b>+19</b>
        <span className="wall-rows">in this one workbook</span>
      </article>
    </div>
  );
}
