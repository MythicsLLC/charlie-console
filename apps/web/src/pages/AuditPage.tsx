/* Audit (Phase 5): every push the account can see, filterable and
 * exportable; for administrators, the append-only activity trail too. */

import { cx, PageHeader, Panel, PanelHeader, TableWrap } from '@charlie/ui';
import { useMemo, useState } from 'react';

import { eventsCsvUrl, uploadsCsvUrl, useAllUploads, useAuditEvents, type EventFilter } from '../api/audit';
import { useSignedIn } from '../api/auth';
import type { UploadStatus } from '../api/uploads';
import { UploadModal } from '../features/uploads/UploadModal';
import { UploadsTable } from '../features/uploads/UploadsTable';
import { PageState } from '../lib/Loading';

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

export function AuditPage() {
  const me = useSignedIn();
  const uploads = useAllUploads();
  const [status, setStatus] = useState<UploadStatus | null>(null);
  const [text, setText] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const shown = useMemo(() => {
    const needle = text.trim().toLowerCase();
    return (uploads.data ?? []).filter(
      (u) =>
        (status === null || u.status === status) &&
        (!needle ||
          [u.fileName, u.businessObject, u.podName, u.workspaceName, u.startedBy, u.requestId]
            .join(' ')
            .toLowerCase()
            .includes(needle)),
    );
  }, [uploads.data, status, text]);

  return (
    <div className="page">
      <PageHeader
        title="Audit"
        intro="Every push to a pod, and how it went."
        actions={
          <a className="btn" href={uploadsCsvUrl(status, null)} download>
            Export CSV
          </a>
        }
      />
      <div className="cloud-toolbar">
        <input
          aria-label="Filter the pushes"
          placeholder="Filter by file, pod, workspace, person or request id…"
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
          <UploadsTable uploads={shown} label="Pushes" onOpen={setOpen} />
        </Panel>
      ) : (
        <PageState error={uploads.error} />
      )}
      {me.role === 'admin' && <Activity />}
      {open !== null && <UploadModal id={open} logLink onClose={() => setOpen(null)} />}
    </div>
  );
}
