/* Upload to Cloud (Part B §B4 "Push to cloud"), in place on the business
 * object's screen: the .dat waiting to go, the live status of the push, and
 * the pushes before it. The one thing in the console that writes into a
 * customer's Oracle HCM, so it is not behind a dialog anybody has to find —
 * it sits under the cards, beside the file it sends.
 *
 * The server does the pushing; this polls it every two seconds while a push
 * is live. Every reason a push may not start is the server's
 * (`/api/uploads/gate`): the feature flags, the pod's password and last
 * Test, a stale .dat, a push already running. This carries that sentence to
 * the button and pushes nothing while it has one. Calls made to the pod are
 * on the Logs page. */

import { ToolSteps } from '@ashutoshswamy/smoui';
import { Button, cx, Panel, PanelHeader, StatePill, TableWrap } from '@charlie/ui';
import { useState } from 'react';
import { Link } from 'react-router';

import type { BusinessObject, Pod } from '../../api/core';
import type { DatFile } from '../../api/journey';
import {
  archiveUrl,
  isLive,
  MESSAGE_PAGE,
  useLoadMessages,
  type Archive,
  type StepState,
  type Upload,
} from '../../api/uploads';
import { plural, relTime } from '../../lib/format';
import { allStepsDone, duration, resultLine, SIDE, stepTime, toolLine, worthWatching } from './pushText';
import type { PushState } from './usePush';

const MARK: Record<StepState, string> = { done: '✓', failed: '✕', running: '', waiting: '', skipped: '–' };

/* The panel's anchor, so a link can name the upload itself: the journey's
   last step scrolls to it, and ?bo=<id>#upload-to-cloud opens it. */
const PUSH_ANCHOR = 'upload-to-cloud';

function Meter({ label, value, total, tone }: { label: string; value: number; total: number; tone?: string }) {
  const pct = total ? Math.round((value / total) * 100) : 0;
  return (
    <div className="push-meter">
      <div className="push-meter-top">
        <span>{label}</span>
        <b>
          {value}
          <span> / {total}</span>
        </b>
      </div>
      <div className={cx('push-bar', tone)}>
        <i style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/* What the load kept. The customer's records are taken out of the workspace
 * when a load finishes, so these three files are the only way back to what
 * was sent: the workbook that came in, the .dat that went out, and Oracle's
 * own account of what it made of it. */
function Archived({ uploadId, archive, className }: { uploadId: number; archive: Archive; className?: string }) {
  return (
    <section className={className}>
      <h4 className="push-h">What this load kept</h4>
      {archive.parts.map((part) => (
        <div key={part.kind} className={cx('push-ready', !part.available && 'is-empty')}>
          <span className="push-ready-icon" aria-hidden="true">
            ⤓
          </span>
          <div className="push-ready-text">
            <b className={part.fileName ? 'mono' : undefined}>{part.fileName || part.label}</b>
            <span>
              {part.label}
              {part.size ? ` · ${Math.max(1, Math.round(part.size / 1024))} KB` : ''}
              {part.detail ? ` · ${part.detail}` : ''}
            </span>
          </div>
          {part.available && (
            <a className="btn btn-sm" href={archiveUrl(uploadId, part.kind)}>
              Download
            </a>
          )}
        </div>
      ))}
      {archive.wipedAt && (
        <p className="push-note">
          The workspace&apos;s copy of the customer&apos;s records was cleared {relTime(archive.wipedAt)} —{' '}
          {plural(archive.wipedRows, 'row')}. Attribute settings and flexfields were kept.
        </p>
      )}
    </section>
  );
}

/* What Oracle made of the file, record by record. The error report workbook
 * holds the same messages and is what gets sent on to a customer; this is
 * for the question somebody actually has in front of the screen - what went
 * wrong with this record - at a point where the records themselves have been
 * taken out of the database and cannot be looked at.
 *
 * A load from before the messages were kept has none, and shows nothing: its
 * workbook is still on the archive above, and an empty table would read as
 * Oracle having been silent. */
function WhatOracleSaid({ upload }: { upload: Upload }) {
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [offset, setOffset] = useState(0);
  const said = useLoadMessages(upload.id, errorsOnly, offset, !isLive(upload));
  const page = said.data;
  if (!page || !page.total) return null;

  const shown = errorsOnly ? page.errors : page.total;
  const from = Math.min(offset + 1, shown);
  const to = Math.min(offset + page.items.length, shown);
  const filter = (on: boolean) => {
    setErrorsOnly(on);
    setOffset(0);
  };
  return (
    <section className="push-said">
      <h4 className="push-h">
        What Oracle said
        <span className="push-said-counts">
          {page.errors > 0 && <span className="push-said-tally is-bad">{plural(page.errors, 'error')}</span>}
          {page.warnings > 0 && <span className="push-said-tally is-warn">{plural(page.warnings, 'warning')}</span>}
          <span className="push-said-tally">{plural(page.total, 'message')}</span>
        </span>
      </h4>
      <div className="push-said-bar">
        {/* The Logs page's own filter, so the two read the same. */}
        <div className="view-toggle" role="group" aria-label="Which messages to show">
          <button
            type="button"
            className={cx('view-opt', !errorsOnly && 'active')}
            aria-pressed={!errorsOnly}
            onClick={() => filter(false)}
          >
            All
          </button>
          <button
            type="button"
            className={cx('view-opt', errorsOnly && 'active')}
            aria-pressed={errorsOnly}
            disabled={!page.errors}
            onClick={() => filter(true)}
          >
            Errors only
          </button>
        </div>
        <span className="push-note">
          {shown ? `Showing ${from}–${to} of ${shown}` : 'No errors in this load'}
          {page.truncated && ' · Oracle had more than this load fetched; the workbook says so too'}
        </span>
      </div>
      <TableWrap label={`What Oracle said about ${upload.fileName}`}>
        <table className="table">
          <thead>
            <tr>
              <th className="num">Line</th>
              <th>Record</th>
              <th>Type</th>
              <th>Message</th>
            </tr>
          </thead>
          <tbody>
            {page.items.map((m) => (
              <tr key={m.id}>
                <td className="num mono">{m.line || <span className="dim">—</span>}</td>
                <td>
                  <span className="mono">{m.userKey || <span className="dim">—</span>}</span>
                  {m.businessObject && <div className="dim">{m.businessObject}</div>}
                </td>
                <td>
                  <span className={cx('push-said-kind', `is-${m.severity}`)}>{m.kind || m.severity}</span>
                </td>
                <td>
                  {m.text}
                  {m.details && <div className="dim">{m.details}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {shown > MESSAGE_PAGE && (
        <div className="push-said-pager">
          <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - MESSAGE_PAGE))}>
            ‹ Previous
          </Button>
          <Button size="sm" disabled={to >= shown} onClick={() => setOffset(offset + MESSAGE_PAGE)}>
            Next ›
          </Button>
        </div>
      )}
    </section>
  );
}

/** One upload, as both the workspace and the Audit dialog draw it.
 *
 *  The two halves of what a load leaves behind are asked for separately,
 *  because the two screens want different halves of it.
 *
 *  `messages` is Oracle's account of the file, record by record. It is a
 *  table of errors from some earlier day, and under the file a workspace is
 *  preparing to send it reads as this push having gone wrong. Audit is where
 *  it belongs, and the workspace links across.
 *
 *  `archive` is the three files the load kept - the workbook that came in,
 *  the .dat that went out, Oracle's report - and those are worth having
 *  wherever somebody is standing when the push finishes, because the records
 *  themselves are cleared out of the workspace at that point and these are
 *  all there is left to download. */
export function StatusPanel({
  upload,
  logLink = true,
  messages = true,
  archive = true,
}: {
  upload: Upload;
  logLink?: boolean;
  messages?: boolean;
  archive?: boolean;
}) {
  const live = isLive(upload);
  const c = upload.counts;
  const line = toolLine(upload.steps);
  return (
    <div className="push-panel">
      <div className="push-summary">
        <div className="push-summary-main">
          <div className="push-file">
            <span className="mono">{upload.fileName}</span> <StatePill label={upload.status} />
          </div>
          <div className="push-where">
            {upload.businessObject} → <b>{upload.podName}</b> · pushed by {upload.startedBy} {relTime(upload.startedAt)}{' '}
            · {live ? 'running' : `took ${duration(upload.durationSeconds)}`}
          </div>
        </div>
        <dl className="push-ids">
          <div>
            <dt>Content ID</dt>
            <dd className="mono">{upload.contentId || '—'}</dd>
          </div>
          <div>
            <dt>Request ID</dt>
            <dd className="mono">{upload.requestId || '—'}</dd>
          </div>
        </dl>
      </div>
      <div className="push-meters">
        <Meter label="Imported" value={c.imported} total={c.records} />
        <Meter label="Loaded" value={c.loaded} total={c.records} tone="is-ok" />
        <Meter label="In error" value={c.errors} total={c.records} tone="is-bad" />
      </div>
      <section>
        <h4 className="push-h">
          What&apos;s happening{' '}
          {live && (
            <span className="push-live">
              <span className="push-dot" />
              Live
            </span>
          )}
        </h4>
        {line ? (
          /* A push that is running, or that landed with nothing refused,
             drawn by smoui's `ToolSteps`: the step in hand turns a spinner,
             the connector fills behind it, and the tick is drawn on when it
             lands. Which is the step anybody standing at this panel is
             looking for, and the old list marked it with nothing at all.
             `toolLine` is what decides this list can tell the truth about
             the push; when it cannot, the panel's own list below does, and
             `features.css` holds both to the same greys. */
          <ToolSteps className="push-tool-steps" steps={line.steps} active={line.active} />
        ) : (
          <ol className="push-steps">
            {upload.steps.map((step) => (
              <li key={step.key} className={`push-step is-${step.state}`}>
                <span className="push-step-mark" aria-hidden="true">
                  {MARK[step.state]}
                </span>
                <div className="push-step-text">
                  <div className="push-step-top">
                    <b>{step.label}</b>
                    <span className="push-side">{SIDE[step.key]}</span>
                    <span className="push-step-time">{stepTime(step.finishedAt)}</span>
                  </div>
                  <div className="push-step-detail">{step.detail}</div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
      {messages && <WhatOracleSaid upload={upload} />}
      {archive && upload.archive && <Archived uploadId={upload.id} archive={upload.archive} />}
      <div className="push-foot">
        <span className="push-note">Every call made to the pod is on the Logs page.</span>
        {logLink && (
          <Link className="push-log-link" to={`/logs/${upload.id}`}>
            View API log ›
          </Link>
        )}
      </div>
    </div>
  );
}

/** The Push to cloud card's buttons. The upload starts here, on the card:
 *  nothing opens first, so what the server allows is what the card offers.
 *
 *  One way to send the file, and it is the careful one. Import only puts the
 *  .dat in the pod's staging tables and stops: Oracle says what it makes of
 *  every line and nobody's records change. The load is then a second press,
 *  made against the data set the pod already holds and after somebody has
 *  read what the import said (`PushPanel`), so nothing reaches a customer's
 *  records in the same breath as the file arriving. HDL's other file action,
 *  import and load in one call, is still what the server takes and what
 *  `usePush` can send - it is simply not a button on this card. */
export function PushActions({ push }: { push: PushState }) {
  const busy = push.live || push.starting;
  return (
    <>
      <Button variant="primary" blockedReason={push.blocked} disabled={busy} onClick={() => push.start('IMPORT_ONLY')}>
        {busy ? 'Uploading…' : 'Import only'}
      </Button>
      {push.canCancel && (
        <Button variant="danger" disabled={push.cancelling} onClick={push.cancel}>
          Cancel push
        </Button>
      )}
    </>
  );
}

/** The upload itself, under the cards: what is waiting to go, how the push
 *  in hand is doing, and the ones before it. */
export function PushPanel({
  push,
  bo,
  pod,
  dat,
}: {
  push: PushState;
  bo: BusinessObject;
  pod: Pod | undefined;
  dat: DatFile | null;
}) {
  const podName = pod?.name ?? 'the pod';
  /* The files are worth offering here only once there is nothing left to
     happen to the push: every step through, and an archive row behind it.
     Up to then the load is still writing them, and a push that failed or was
     cancelled has an account on Audit rather than a set of downloads. */
  const kept = !!push.shown?.archive && allStepsDone(push.shown.steps);
  /* And the running account of the push comes off the screen the moment it
     has nothing left to say (`worthWatching`), which leaves the workspace
     showing what is happening now and the file waiting to go - not a
     photograph of a push that finished last night. */
  const watching = !!push.shown && worthWatching(push.shown);
  return (
    <Panel className="bo-push">
      <PanelHeader
        title={
          <span id={PUSH_ANCHOR}>
            Upload to Cloud · {bo.name} → {podName}
          </span>
        }
        intro="The .dat goes to the pod through HCM Data Loader. Every call made to the pod is on the Logs page."
        actions={
          push.shown ? (
            <Link className="btn btn-sm" to={`/logs/${push.shown.id}`}>
              Open Logs
            </Link>
          ) : undefined
        }
      />
      <div className="bo-push-body">
        <section className="push-waiting">
          <h4 className="push-h">Ready to push</h4>
          {dat && !dat.outOfDate ? (
            <div className="push-ready">
              <span className="push-ready-icon" aria-hidden="true">
                ⇪
              </span>
              <div className="push-ready-text">
                <b className="mono">{dat.fileName}</b>
                <span>
                  {plural(dat.components.length, 'component')} · {plural(dat.records, 'record')} · generated by{' '}
                  {dat.createdBy} {relTime(dat.createdAt)} → {podName}
                </span>
              </div>
            </div>
          ) : (
            <div className="push-ready is-empty">
              {dat
                ? `${dat.fileName} is out of date (${dat.staleComponents.join(', ')} changed). Generate it again first.`
                : 'No DAT file waiting. Generate HDL on the Create DAT file card first.'}
            </div>
          )}
        </section>

        {push.canLoad && push.shown && (
          <section className="push-waiting">
            <h4 className="push-h">Imported, waiting to be loaded</h4>
            <div className="push-ready">
              <span className="push-ready-icon" aria-hidden="true">
                ⇪
              </span>
              <div className="push-ready-text">
                <b>
                  {plural(push.shown.counts.imported, 'record')} in {podName}
                  &apos;s staging tables
                </b>
                <span>
                  Nothing has reached the customer&apos;s records yet. Read what Oracle said on{' '}
                  <Link to={`/audit?upload=${push.shown.id}`}>Audit</Link>, then either load this data set or leave it
                  and build the file again — the workspace still has its rows.
                </span>
              </div>
              <Button variant="primary" disabled={push.loadingNow} onClick={push.loadNow}>
                {push.loadingNow ? 'Loading…' : 'Load this data set'}
              </Button>
            </div>
            <p className="push-note">
              The file is already in {podName}: loading it sends nothing again and keeps the same data set (Request ID{' '}
              {push.shown.requestId}).
            </p>
          </section>
        )}

        {push.shown ? (
          <>
            {/* The push as it happens: the meters and the step list, while
                there is something to watch. Oracle's messages are never
                here - a table of errors from some earlier day, under the
                file a workspace is preparing to send, reads as this push
                having gone wrong - and the line below carries somebody to
                Audit for them. */}
            {watching && <StatusPanel upload={push.shown} messages={false} archive={false} />}
            {/* What the load kept outlives the account of how it went: when
                a load finishes the workspace's copy of the customer's
                records is cleared, and these files are the only way back to
                what was sent. So they stay when the rest of it goes. */}
            {push.shown.archive && allStepsDone(push.shown.steps) && (
              <Archived className="push-waiting" uploadId={push.shown.id} archive={push.shown.archive} />
            )}
            <p className="push-note">
              What Oracle said about each record{kept ? '' : ', and the files this load kept,'} {kept ? 'is' : 'are'} on{' '}
              <Link to={`/audit?upload=${push.shown.id}`}>Audit</Link>.
            </p>
          </>
        ) : (
          <div className="push-empty">
            {push.loadingList ? 'Asking the server for the latest status…' : `Nothing pushed to ${podName} yet.`}
          </div>
        )}

        {push.uploads && push.uploads.length > 1 && (
          <section className="push-history">
            <h4 className="push-h">Earlier pushes</h4>
            <div className="push-history-list">
              {push.uploads.map((u) => (
                <button
                  type="button"
                  key={u.id}
                  className={cx('push-history-row', u.id === push.shownId && 'is-active')}
                  onClick={() => push.pick(u.id)}
                >
                  <span className="mono">#{u.id}</span>
                  <StatePill label={u.status} />
                  <span className="push-history-result">{resultLine(u)}</span>
                  <span className="dim">{relTime(u.startedAt)}</span>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </Panel>
  );
}
