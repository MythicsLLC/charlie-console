/* Logs (mockup pages/logs.js): every call made to a pod while pushing a .dat —
 * upload to UCM, submit the data set, each status poll — with what the pod
 * answered, newest first. /logs/:uploadId shows one upload's calls. Clicking a
 * row opens that upload's live status. */

import { Button, cx, EmptyNote, Modal, PageHeader, Panel, TableWrap } from '@charlie/ui';
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';

import { useLogs, useUpload, type ApiCall } from '../api/uploads';
import { StatusPanel } from '../features/journey/PushDialog';
import { plural } from '../lib/format';
import { PageState } from '../lib/Loading';

const HCM_PREFIX = '/hcmRestApi/resources/11.13.18.05';
const METHODS = ['all', 'POST', 'GET'] as const;

const isError = (c: ApiCall) => c.status === null || c.status >= 400;

function UploadModal({ id, onClose }: { id: number; onClose: () => void }) {
  const upload = useUpload(id);
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Upload #${id}`}
      size="large"
      foot={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {upload.data ? (
        <StatusPanel upload={upload.data} logLink={false} />
      ) : (
        <EmptyNote>{upload.error ? upload.error.message : 'Asking the server for the latest status…'}</EmptyNote>
      )}
    </Modal>
  );
}

export function LogsPage() {
  const { uploadId: param } = useParams();
  const uploadId = param ? Number(param) : null;
  const logs = useLogs(false, uploadId);
  const [text, setText] = useState('');
  const [method, setMethod] = useState<(typeof METHODS)[number]>('all');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [open, setOpen] = useState<number | null>(null);

  const all = logs.data;
  const errors = all?.filter(isError).length ?? 0;
  const shown = useMemo(() => {
    const needle = text.trim().toLowerCase();
    return (all ?? []).filter(
      (c) =>
        (method === 'all' || c.method === method) &&
        (!errorsOnly || isError(c)) &&
        (!needle ||
          [c.fileName, c.podName, c.businessObject, c.workspaceName, c.method, c.path, c.summary, String(c.status)]
            .join(' ')
            .toLowerCase()
            .includes(needle)),
    );
  }, [all, text, method, errorsOnly]);

  return (
    <div className="page">
      <PageHeader title="Logs" intro="Every call made to your pods' instances." />
      <div className="cloud-toolbar">
        <input
          aria-label="Filter the calls"
          placeholder="Filter by file, pod, endpoint or response…"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="view-toggle" role="group" aria-label="Method">
          {METHODS.map((m) => (
            <button
              type="button"
              key={m}
              className={cx('view-opt', method === m && 'active')}
              aria-pressed={method === m}
              onClick={() => setMethod(m)}
            >
              {m === 'all' ? 'All calls' : m}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={cx('view-opt log-errors', errorsOnly && 'active')}
          aria-pressed={errorsOnly}
          onClick={() => setErrorsOnly(!errorsOnly)}
        >
          Errors only{errors > 0 && <span className="log-count">{errors}</span>}
        </button>
        {uploadId !== null && (
          <Link className="log-scope" to="/logs" title="Show every upload">
            Upload #{uploadId} <span aria-hidden="true">✕</span>
          </Link>
        )}
      </div>
      {all ? (
        <Panel>
          <TableWrap label="Calls made to pods">
            <table className="table log-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Upload</th>
                  <th>Pod</th>
                  <th>Method</th>
                  <th>Endpoint</th>
                  <th>Status</th>
                  <th>Response</th>
                </tr>
              </thead>
              <tbody>
                {shown.length ? (
                  shown.map((c) => (
                    <tr
                      key={c.id}
                      className="log-row"
                      tabIndex={0}
                      onClick={() => setOpen(c.uploadId)}
                      onKeyDown={(e) => e.key === 'Enter' && setOpen(c.uploadId)}
                    >
                      <td className="mono log-time">{new Date(c.at).toLocaleString()}</td>
                      <td>
                        <div className="mono log-file">{c.fileName}</div>
                        <div className="dim log-sub">
                          #{c.uploadId} · {c.businessObject}
                        </div>
                      </td>
                      <td>
                        <span className="pod-chip">{c.podName}</span>
                      </td>
                      <td>
                        <span className={`log-method is-${c.method.toLowerCase()}`}>{c.method}</span>
                      </td>
                      <td className="mono log-path" title={c.path}>
                        {c.path.replace(HCM_PREFIX, '')}
                      </td>
                      <td>
                        <span
                          className={cx(
                            'log-status',
                            c.status === null ? 'is-pending' : isError(c) ? 'is-bad' : 'is-ok',
                          )}
                        >
                          {c.status ?? '—'}
                        </span>
                      </td>
                      <td className="log-summary">{c.summary}</td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={7} className="empty-note">
                      {all.length
                        ? 'No calls match these filters.'
                        : 'No calls yet. They appear here as soon as a DAT file is pushed.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </TableWrap>
          {shown.length > 0 && (
            <div className="table-foot">
              <span className="dim">
                {plural(shown.length, 'call')}
                {uploadId !== null ? ` for upload #${uploadId}` : ''} · newest first
              </span>
            </div>
          )}
        </Panel>
      ) : (
        <PageState error={logs.error} />
      )}
      {open !== null && <UploadModal id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
