/* The drawn parts of the front page.
 *
 * The two panels here are the console drawn rather than screenshotted: they
 * are built from the same tokens, type and borders as the real screens, so
 * they are sharp at every width and in both themes, they need no image
 * pipeline, and they cannot go stale the way a PNG of a UI does. They are
 * illustrations of a load and say so in their captions - every number in them
 * is the example Worker load this page talks about and nothing more.
 *
 * Both are `aria-hidden` under a caption that says what they show, because a
 * screen reader read the whole of a drawn UI gets a pile of numbers with no
 * screen around them. The sections they sit in carry the same facts in prose.
 */

/* ----------------------------------------------------------- the console */

const COMPONENTS = [
  { name: 'Worker', rows: '1,284', state: 'done' },
  { name: 'PersonName', rows: '1,284', state: 'done' },
  { name: 'PersonAddress', rows: '1,190', state: 'done' },
  { name: 'PersonEmail', rows: '1,284', state: 'done' },
  { name: 'WorkRelationship', rows: '1,611', state: 'done' },
  { name: 'Assignment', rows: '1,842', state: 'held' },
  { name: 'ContractDetails', rows: '402', state: 'wait' },
] as const;

const DAT = [
  'METADATA|Worker|PersonNumber|EffectiveStartDate|ActionCode',
  'MERGE|Worker|P100294_1|2026-01-01|HIRE',
  'MERGE|Worker|P100294_2|2026-04-18|REHIRE',
  'MERGE|Worker|P100401_1|2026-03-11|GLB_XFER',
] as const;

/** The hero's picture of the product: a load that has been staged, checked
 *  and pushed, with the file it built and what the pod said back. */
export function ConsoleFrame() {
  return (
    <figure className="hm-shot" data-shot>
      <div className="hm-frame" aria-hidden="true">
        <div className="hm-frame-bar">
          <span className="hm-dots">
            <i />
            <i />
            <i />
          </span>
          <span className="hm-frame-title">Worker · Jan 2026 intake</span>
          <span className="hm-pod">
            <i className="hm-live" />
            ACME-UAT
          </span>
        </div>
        <div className="hm-frame-body">
          <div className="hm-side">
            <p className="hm-side-head">Components</p>
            <ul className="hm-side-list">
              {COMPONENTS.map((c) => (
                <li className={`is-${c.state}`} key={c.name}>
                  <span>{c.name}</span>
                  <b className="num">{c.rows}</b>
                </li>
              ))}
            </ul>
            <p className="hm-side-more">+24 more in this workbook</p>
          </div>
          <div className="hm-main">
            <div className="hm-tiles">
              <div className="hm-tile" data-tile>
                <span>Staged</span>
                <b className="num" data-tally="1284">
                  1,284
                </b>
              </div>
              <div className="hm-tile is-held" data-tile>
                <span>Held by rules</span>
                <b className="num" data-tally="3">
                  3
                </b>
              </div>
              <div className="hm-tile is-done" data-tile>
                <span>Loaded</span>
                <b className="num" data-tally="1281">
                  1,281
                </b>
              </div>
            </div>
            <div className="hm-file">
              <p className="hm-file-head">
                Worker.dat
                <span className="hm-file-sum">sha256 7f3c…a91d</span>
              </p>
              <code>
                {DAT.map((line, i) => (
                  <span className={i === 0 ? 'is-meta' : ''} data-dat key={line}>
                    {line}
                  </span>
                ))}
              </code>
            </div>
            <p className="hm-verdict">
              <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M3 8.5 6.4 12 13 4.5" />
              </svg>
              ACME-UAT accepted 1,281 of 1,281
            </p>
          </div>
        </div>
      </div>
      <figcaption>
        An example Worker load: 1,284 records staged, three held by a rule, the rest accepted by the pod.
      </figcaption>
    </figure>
  );
}

/* ------------------------------------------------------------ what's held */

const HELD = [
  { why: 'Hire date is before date of birth', who: '100318', rule: 'HIRE_AFTER_DOB' },
  { why: 'No legislation code for GB', who: '100401', rule: 'LEG_CODE_REQUIRED' },
  { why: 'Duplicate assignment number', who: '100294', rule: 'ASG_NUMBER_UNIQUE' },
] as const;

/** The rules section's evidence: three records that did not go, each still
 *  carrying the rule that stopped it and the record it belongs to. */
export function HeldPanel() {
  return (
    <figure className="hm-held" data-held-panel>
      <div className="hm-panel" aria-hidden="true">
        <div className="hm-panel-head">
          <span>Held records</span>
          <span className="hm-count num">3 of 1,284</span>
        </div>
        <ul>
          {HELD.map((h) => (
            <li data-held-row key={h.who}>
              <span className="hm-held-why">
                {h.why}
                {/* The bar the rules draw across it, as an element rather
                    than a pseudo-element so `motion.ts` can draw it. It rests
                    drawn: a still page shows what the rules decided. */}
                <i className="hm-strike" data-strike />
              </span>
              <span className="hm-held-rule mono">{h.rule}</span>
              <span className="hm-held-who num">#{h.who}</span>
            </li>
          ))}
        </ul>
        <p className="hm-panel-foot">None of these reached Oracle. The other 1,281 did.</p>
      </div>
      <figcaption>
        A held record keeps the rule that stopped it and the record number it belongs to, so it can be fixed rather than
        hunted for.
      </figcaption>
    </figure>
  );
}
