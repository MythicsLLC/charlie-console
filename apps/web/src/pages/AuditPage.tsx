/* Audit (Phase 5): every push the account can see — who sent what, where,
 * when, how long it took and what the instance did with it — filterable and
 * exportable; for administrators, the append-only activity trail too. */

import { cx, PageHeader, Panel, PanelHeader, StatCard, StatePill, TableWrap } from '@charlie/ui';
import { useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { eventsCsvUrl, uploadsCsvUrl, useAllUploads, useAuditEvents, type EventFilter } from '../api/audit';
import { useSignedIn } from '../api/auth';
import { isLive, type Upload, type UploadStatus } from '../api/uploads';
import { duration, resultLine } from '../features/journey/pushText';
import { UploadModal } from '../features/pushes/UploadModal';
import { formatStamp, relTime } from '../lib/format';
import { PageState } from '../lib/Loading';
import { usePageShortcuts } from '../lib/shortcuts';

const STATUSES: Array<[UploadStatus | null, string]> = [
  [null, 'All'],
  ['In progress', 'In progress'],
  ['Succeeded', 'Succeeded'],
  ['Completed with errors', 'With errors'],
  ['Failed', 'Failed'],
];
const ENTITIES = ['', 'pod', 'workspace', 'user', 'rule', 'report', 'upload', 'business object', 'component'];

function Activity() {
  const [filter, setFilter] = useState<EventFilter>({ entity: '', actor: '' });
  const events = useAuditEvents(filter, true);
  return (
    <Panel>
      <PanelHeader title="Activity" intro="Who did what, and when. Append-only; newest first." />
      <div className="cloud-toolbar">
        <select
          aria-label="Entity"
          value={filter.entity}
          onChange={(e) => setFilter({ ...filter, entity: e.target.value })}
        >
          {ENTITIES.map((e) => (
            <option key={e} value={e}>
              {e || 'Everything'}
            </option>
          ))}
        </select>
        <input
          aria-label="Who"
          placeholder="Username"
          value={filter.actor}
          onChange={(e) => setFilter({ ...filter, actor: e.target.value.trim() })}
        />
        <a className="btn btn-sm" href={eventsCsvUrl(filter)} download>
          Export CSV
        </a>
      </div>
      {events.data ? (
        <TableWrap label="Activity">
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {events.data.length ? (
                events.data.map((e) => (
                  <tr key={e.id}>
                    <td className="mono log-time">{new Date(e.at).toLocaleString()}</td>
                    <td>{e.actorName || '—'}</td>
                    <td>{e.action}</td>
                    <td>
                      {e.entity} <span className="dim mono">{e.entityId}</span>
                    </td>
                    <td className="log-summary mono">{e.after ? JSON.stringify(e.after) : ''}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className="empty-note">
                    Nothing matches.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </TableWrap>
      ) : (
        <PageState error={events.error} />
      )}
    </Panel>
  );
}

const searchText = (u: Upload): string =>
  [u.fileName, u.businessObject, u.module, u.workspaceName, u.podName, u.startedBy, u.requestId, u.status]
    .join(' ')
    .toLowerCase();

function PushesTable({
  uploads,
  empty,
  onOpen,
}: {
  uploads: Upload[];
  /** What to say when nothing is listed. */
  empty: string;
  onOpen: (id: number) => void;
}) {
  return (
    <TableWrap label="Pushes">
      <table className="table audit-table">
        <thead>
          <tr>
            <th>File</th>
            <th>Business object</th>
            <th>Workspace</th>
            <th>Pod</th>
            <th>Pushed by</th>
            <th>Started</th>
            <th>Took</th>
            <th>Result</th>
            <th>
              <span className="visually-hidden">Open</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {uploads.length ? (
            uploads.map((u) => (
              <tr
                key={u.id}
                className="audit-row"
                tabIndex={0}
                onClick={() => onOpen(u.id)}
                onKeyDown={(e) => e.key === 'Enter' && onOpen(u.id)}
              >
                <td>
                  <div className="mono audit-file">{u.fileName}</div>
                  <div className="dim audit-id">
                    #{u.id}
                    {u.requestId && ` · Request ${u.requestId}`}
                  </div>
                </td>
                <td>
                  <div>{u.businessObject}</div>
                  <div className="dim">{u.module}</div>
                </td>
                <td>{u.workspaceName}</td>
                <td>
                  <span className="pod-chip">{u.podName}</span>
                </td>
                <td>{u.startedBy}</td>
                <td>
                  <div className="mono job-stamp">{formatStamp(u.startedAt)}</div>
                  <div className="dim job-rel">{relTime(u.startedAt)}</div>
                </td>
                <td className="dim">{duration(u.durationSeconds)}</td>
                <td>
                  <StatePill label={u.status} />
                  <div className="dim audit-result">{resultLine(u)}</div>
                </td>
                <td className="audit-chev" aria-hidden="true">
                  ›
                </td>
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={9} className="empty-note">
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </TableWrap>
  );
}

export function AuditPage() {
  const me = useSignedIn();
  const uploads = useAllUploads();
  const [status, setStatus] = useState<UploadStatus | null>(null);
  const [text, setText] = useState('');
  /* ?upload=<id> opens that load's record straight away. The workspace's
     Upload to Cloud card no longer carries the record itself and links here
     for it, so the link has to land on the load and not on the list. */
  const [params, setParams] = useSearchParams();
  const asked = Number(params.get('upload'));
  const [picked, setPicked] = useState<number | null>(null);
  const open = picked ?? (Number.isInteger(asked) && asked > 0 ? asked : null);
  const close = () => {
    setPicked(null);
    if (params.has('upload')) {
      const next = new URLSearchParams(params);
      next.delete('upload');
      setParams(next, { replace: true });
    }
  };
  // The box `/` puts the caret in, and the link `x` follows: the download
  // is the anchor's, so the key presses the anchor rather than building the
  // same URL a second time.
  const filterBox = useRef<HTMLInputElement | null>(null);
  const csv = useRef<HTMLAnchorElement | null>(null);
  /* The page's own keys: the box that narrows the list, and the one button
   * in the header. */
  usePageShortcuts([
    { key: '/', label: 'Filter the pushes', run: () => filterBox.current?.focus() },
    { key: 'x', label: 'Export CSV', run: () => csv.current?.click() },
  ]);

  const all = useMemo(() => uploads.data ?? [], [uploads.data]);
  const needle = text.trim().toLowerCase();
  const shown = useMemo(
    () => all.filter((u) => (status === null || u.status === status) && (!needle || searchText(u).includes(needle))),
    [all, status, needle],
  );
  const count = (wanted: UploadStatus) => all.filter((u) => u.status === wanted).length;
  const running = all.filter(isLive).length;
  const empty = needle
    ? 'No uploads match that filter.'
    : all.length
      ? 'No uploads with that status.'
      : "Nothing has been pushed yet. Create a DAT file on a business object's screen, then push it from its Push to cloud card.";

  return (
    <div className="page">
      <PageHeader
        title="Audit"
        intro="Every push to a pod, and how it went."
        actions={
          <a className="btn" ref={csv} href={uploadsCsvUrl(status, null)} download>
            Export CSV
          </a>
        }
      />
      <div className="stat-grid">
        <StatCard title="Pushes" value={all.length} sub={running ? `${running} in progress` : undefined} />
        <StatCard title="Succeeded" value={count('Succeeded')} />
        <StatCard title="With errors" value={count('Completed with errors')} />
        <StatCard title="Failed" value={count('Failed')} />
      </div>
      <div className="cloud-toolbar">
        <input
          ref={filterBox}
          aria-label="Filter the pushes"
          placeholder="Filter by file, business object, pod, person or request ID…"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="view-toggle" role="group" aria-label="Status">
          {STATUSES.map(([value, label]) => (
            <button
              type="button"
              key={label}
              className={cx('view-opt', status === value && 'active')}
              aria-pressed={status === value}
              onClick={() => setStatus(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {uploads.data ? (
        <Panel>
          <PushesTable uploads={shown} empty={empty} onOpen={setPicked} />
        </Panel>
      ) : (
        <PageState error={uploads.error} />
      )}
      {me.role === 'admin' && <Activity />}
      {open !== null && <UploadModal id={open} logLink onClose={close} />}
    </div>
  );
}
