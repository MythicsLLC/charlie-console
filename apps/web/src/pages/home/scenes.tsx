/* What is on the track.
 *
 * Each one is an artefact of the console, drawn rather than screenshotted, so
 * it is right at every width and the motion can take it apart. None of them
 * is a card: there is one field colour on this page and these are drawn on
 * it, in rules and type, with one solid mark for the thing that is wrong.
 */

import { SHAPE } from './shapes';

/* -------------------------------------------------------------------- note */

/** A leader and a line of somebody speaking - the only voice on the page that
 *  is not the product's. */
export function Note({ children }: { children: string }) {
  return (
    <p className="note" data-callout>
      <svg viewBox="0 0 56 8" fill="none" aria-hidden="true">
        <path className="mark-stroke" data-leader d="M0 4h50" />
        <path className="mark-stroke" data-leader d="M50 1v6" />
      </svg>
      {children}
    </p>
  );
}

/* ------------------------------------------------------------------- shape */

export function RunShape() {
  return (
    <svg className="shape" viewBox="0 0 120 120" fill="none" aria-hidden="true">
      <path id="trip-morph" d={SHAPE.grid} />
    </svg>
  );
}

/* ------------------------------------------------------------------- sheet */

const SHEET_ROWS = [
  ['100294', 'HIRE', 'Rao', '2026-01-01'],
  ['100294', 'REHIRE', 'Rao', '2026-04-18'],
  ['100318', '', 'Shah', '2026-02-02'],
  ['100401', 'GLB_XFER', 'Okafor', '2026-03-11'],
];

export function Sheet() {
  const tabs = ['Worker', 'PersonName', 'PersonAddress', 'PersonEmail', 'PersonPhone', 'WorkRelationship', '+25'];
  return (
    <>
      <div className="tabrail">
        <div className="tabs" data-drag-tabs>
          {tabs.map((t, i) => (
            <span className={i === 0 ? 'on' : ''} key={t}>
              {t}
            </span>
          ))}
        </div>
      </div>
      <table className="rows">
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
                <td key={j} className={cell ? '' : 'gap'}>
                  {cell || ' '}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <Note>no action code on 100318 — ask Priya</Note>
    </>
  );
}

/* -------------------------------------------------------------------- keys
 *
 * It opens on the thing iterators exist for: a person number alone gives one
 * worker with two work relationships the same key twice, and two rows with
 * the same key are one record. Throw the count in and the duplicate goes.
 * Not a toy - this is what `services/transform` does with the same template. */

export function Keys() {
  const keys = [
    { key: 'P100294', dupe: true },
    { key: 'P100294', dupe: true },
    { key: 'P100318', dupe: false },
    { key: 'P100401', dupe: false },
  ];
  return (
    <>
      <div className="slot-line">
        <span className="of">SourceSystemId</span>
        <span className="eq">=</span>
        <span className="slot has-chip" data-slot>
          <span className="slot-hint">drop a chip here</span>
          <button type="button" className="chip is-placed" data-chip="person">
            {'{PersonNumber}'}
          </button>
        </span>
      </div>
      <div className="floor" data-floor>
        <button type="button" className="chip" data-chip="iter">
          {'{Iterator:Relationship}'}
        </button>
        <button type="button" className="chip" data-chip="merge">
          MERGE
        </button>
      </div>
      <div className="keys" data-keys-out>
        {keys.map((k, i) => (
          <span className={k.dupe ? 'is-dupe' : ''} key={i}>
            {k.key}
          </span>
        ))}
      </div>
      <p className="said keys-hint">
        Two of those keys are the same, so Fusion would read two work relationships as one. Throw the count in.
      </p>
    </>
  );
}

/* ------------------------------------------------------------------- rules
 *
 * Three records the rules will not pass, and they are held rather than lost:
 * they lurch at the gate, a bar is drawn across each one, and there they
 * stay with their reason and their record number still on them. Nothing
 * leaves the page, which is the thing this stop is about - and a list that
 * emptied itself also left a hole in the stop where the records had been. */

export function Held() {
  const held = [
    { why: 'Hire date before date of birth', who: '100318' },
    { why: 'No legislation code for GB', who: '100401' },
    { why: 'Duplicate assignment number', who: '100294' },
  ];
  return (
    <>
      <div className="count">
        <b data-count>1,284</b>
        <span data-count-said>records staged</span>
      </div>
      <ul className="held-list">
        {held.map((h) => (
          <li className="held" data-held key={h.who}>
            <i className="x" data-held-mark />
            {h.why}
            <span className="who">{h.who}</span>
            {/* The bar the rules draw across it. Struck is how this page says
                a record is going nowhere, and the record stays where it is
                and keeps saying why. */}
            <i className="bar" data-bar />
          </li>
        ))}
      </ul>
      <p className="said rules-note">
        Each one keeps its reason and the record it belongs to. None of them reaches Oracle.
      </p>
    </>
  );
}

/* -------------------------------------------------------------------- file */

export function File() {
  const lines = [
    'MERGE|Worker|P100294_1|2026-01-01|HIRE',
    'MERGE|Worker|P100294_2|2026-04-18|REHIRE',
    'MERGE|Worker|P100401_1|2026-03-11|GLB_XFER',
  ];
  return (
    <>
      <div className="file">
        <code>
          <span className="head" data-dat-line>
            METADATA|Worker|PersonNumber|EffectiveStartDate|ActionCode
          </span>
          {lines.map((l) => (
            <span data-dat-line key={l}>
              {l}
            </span>
          ))}
        </code>
      </div>
      <p className="reply" data-reply>
        <i />
        ACME-UAT accepted 1,281 of 1,281
      </p>
    </>
  );
}

/* -------------------------------------------------------------------- wall */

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

export function Wall() {
  return (
    <ul className="wall" data-wall>
      {WALL.map((c) => (
        <li data-wall-card key={c.name}>
          <span className={c.done ? '' : 'wait'}>{c.name}</span>
          <span className="rows-n">{c.rows}</span>
        </li>
      ))}
      <li className="more" data-wall-card>
        +19 more in this one workbook
      </li>
    </ul>
  );
}
