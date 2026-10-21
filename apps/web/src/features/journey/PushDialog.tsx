/* Push to cloud (Part B §B4 "Push to cloud dialog", mockup views/pushStatus.js):
 * the .dat waiting to go, the latest push's live status, and the pushes
 * before it. The server does the pushing; this polls it every two seconds
 * while a push is live. Calls made to the pod are on the Logs page. */

import { Button, cx, Modal, StatePill } from '@charlie/ui';
import { useState } from 'react';
import { Link } from 'react-router';

import type { BusinessObject, Pod } from '../../api/core';
import type { DatFile } from '../../api/journey';
import {
  archiveUrl,
  isLive,
  usePushGate,
  useUpload,
  useUploadActions,
  useUploads,
  type Archive,
  type StepState,
  type Upload,
} from '../../api/uploads';
import { plural, relTime } from '../../lib/format';
import { duration, resultLine } from './pushText';
import { quietly, useRun } from '../../lib/useRun';

const MARK: Record<StepState, string> = { done: '✓', failed: '✕', running: '', waiting: '', skipped: '–' };
const SIDE: Record<string, string> = {
  build: 'Mythics',
  ucm: 'Instance',
  submit: 'Instance',
  import: 'Instance',
  load: 'Instance',
  report: 'Instance',
};

const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString() : '');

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
function Archived({ uploadId, archive }: { uploadId: number; archive: Archive }) {
  return (
    <section>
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

export function StatusPanel({ upload, logLink = true }: { upload: Upload; logLink?: boolean }) {
  const live = isLive(upload);
  const c = upload.counts;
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
                  <span className="push-step-time">{time(step.finishedAt)}</span>
                </div>
                <div className="push-step-detail">{step.detail}</div>
              </div>
            </li>
          ))}
        </ol>
      </section>
      {upload.archive && <Archived uploadId={upload.id} archive={upload.archive} />}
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

export function PushDialog({
  workspaceId,
  bo,
  pod,
  dat,
  onClose,
}: {
  workspaceId: number;
  bo: BusinessObject;
  pod: Pod | undefined;
  dat: DatFile | null;
  onClose: () => void;
}) {
  const uploads = useUploads(workspaceId, bo.id);
  const [picked, setPicked] = useState<number | null>(null);
  const shownId = picked ?? uploads.data?.[0]?.id ?? null;
  const shown = useUpload(shownId);
  const gate = usePushGate(workspaceId, bo.id, true);
  const actions = useUploadActions(workspaceId, bo.id);
  const run = useRun();
  const live = isLive(shown.data);
  const podName = pod?.name ?? 'the pod';
  const blocked = live ? 'A push is running' : (gate.data?.blockedReason ?? (gate.isPending ? 'Checking…' : undefined));

  function start() {
    quietly(
      run(
        () => actions.start.mutateAsync(),
        (u) => `Pushing ${u.fileName} to ${u.podName}`,
      ).then((u) => setPicked(u.id)),
    );
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Upload to Cloud · ${bo.name} → ${podName}`}
      size="large"
      foot={
        <>
          {shown.data && (
            <Link className="btn foot-left" to={`/logs/${shown.data.id}`}>
              Open Logs
            </Link>
          )}
          {shown.data?.canCancel && (
            <Button
              variant="danger"
              disabled={actions.cancel.isPending}
              onClick={() => quietly(run(() => actions.cancel.mutateAsync(shown.data!.id), 'Push cancelled'))}
            >
              Cancel push
            </Button>
          )}
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" blockedReason={blocked} disabled={actions.start.isPending} onClick={start}>
            {live || actions.start.isPending ? 'Uploading…' : 'Start upload'}
          </Button>
        </>
      }
    >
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

      {shown.data ? (
        <StatusPanel upload={shown.data} />
      ) : (
        <div className="push-empty">
          {uploads.isPending ? 'Asking the server for the latest status…' : `Nothing pushed to ${podName} yet.`}
        </div>
      )}

      {uploads.data && uploads.data.length > 1 && (
        <section className="push-history">
          <h4 className="push-h">Earlier pushes</h4>
          <div className="push-history-list">
            {uploads.data.map((u) => (
              <button
                type="button"
                key={u.id}
                className={cx('push-history-row', u.id === shownId && 'is-active')}
                onClick={() => setPicked(u.id)}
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
    </Modal>
  );
}
