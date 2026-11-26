/* Logs (mockup pages/logs.js): every call made to a pod while pushing a .dat —
 * upload to UCM, submit the data set, each status poll, the data set's
 * messages — with what the pod answered, newest first. /logs/:uploadId shows
 * one upload's calls. Clicking a row opens that upload's live status.
 *
 * The Response column holds this module's reading of the answer. Opening a row
 * shows the answer itself, whatever the step and whatever the status, because
 * a reading is no use when the question is why Oracle said that: a 404 on a
 * data set submitted a second earlier is not explained by the word "404". The
 * body is asked for a row at a time (`useLogResponse`) and never travels with
 * the list. */

import { Button, cx, PageHeader, Panel, TableWrap } from '@charlie/ui';
import { Fragment, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';

import { useLogResponse, useLogs, type ApiCall } from '../api/uploads';
import { UploadModal } from '../features/pushes/UploadModal';
import { plural } from '../lib/format';
import { PageState } from '../lib/Loading';
import { usePageShortcuts } from '../lib/shortcuts';

const HCM_PREFIX = '/hcmRestApi/resources/11.13.18.05';
const METHODS = ['all', 'POST', 'GET'] as const;

const isError = (c: ApiCall) => c.status === null || c.status >= 400;

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** JSON laid out to be read; anything else exactly as the pod sent it. */
function laidOut(text: string, contentType: string): string {
  if (!contentType.includes('json')) return text;
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text; // a JSON answer that was cut mid-value is still worth reading
  }
}

/** One call's answer, under the row that asked for it. */
function ResponseRow({ call }: { call: ApiCall }) {
  const body = useLogResponse(call.id);
  const [copied, setCopied] = useState(false);
  const text = body.data ? laidOut(body.data.text, body.data.contentType) : '';

  const copy = () => {
    void navigator.clipboard?.writeText(body.data?.text ?? '').then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <tr className="log-body-row">
      <td colSpan={7}>
        <div className="log-body">
          <div className="log-body-head">
            <span className="mono dim">
              {call.method} {call.path}
            </span>
            <span className="dim">
              {call.contentType || 'no content type'} · {size(call.responseBytes)}
              {body.data?.cut && ` · showing the first ${size(text.length)}`}
            </span>
            {body.data?.text && (
              <Button size="sm" onClick={copy}>
                {copied ? 'Copied' : 'Copy'}
              </Button>
            )}
          </div>
          {body.isPending ? (
            <div className="dim">Asking the server for what the pod said…</div>
          ) : body.error ? (
            <div className="log-body-note">{body.error.message}</div>
          ) : body.data?.wiped ? (
            <div className="log-body-note">
              This load finished, so the customer’s records — and the answers that quoted them — were taken out of the
              database. What Oracle said about each record is under the upload, and in its error report.
            </div>
          ) : text ? (
            <pre className="code-block log-body-text">{text}</pre>
          ) : (
            <div className="log-body-note">
              The pod sent no body with this one{call.status === null && ', because nothing came back at all'}.
            </div>
          )}
        </div>
      </td>
    </tr>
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
  const [bodies, setBodies] = useState<ReadonlySet<number>>(new Set());

  const toggleBody = (id: number) =>
    setBodies((shownBodies) => {
      const next = new Set(shownBodies);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  // The box the page's `/` puts the caret in.
  const filterBox = useRef<HTMLInputElement | null>(null);

  const all = logs.data;
  const errors = all?.filter(isError).length ?? 0;
  /* The page's own keys: the box that narrows the list, and the toggle that
   * is the whole reason most people open this page. */
  usePageShortcuts([
    { key: '/', label: 'Filter the calls', run: () => filterBox.current?.focus() },
    {
      key: 'e',
      label: errorsOnly ? 'Show every call again' : `Errors only${errors ? ` (${errors})` : ''}`,
      run: () => setErrorsOnly(!errorsOnly),
    },
  ]);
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
          ref={filterBox}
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
                    <Fragment key={c.id}>
                      <tr
                        className={cx('log-row', bodies.has(c.id) && 'is-open')}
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
                        <td className="log-summary">
                          <span className="log-summary-text">{c.summary}</span>
                          <button
                            type="button"
                            className={cx('log-body-toggle', bodies.has(c.id) && 'is-open')}
                            aria-expanded={bodies.has(c.id)}
                            onClick={(e) => {
                              e.stopPropagation(); // the row itself opens the upload
                              toggleBody(c.id);
                            }}
                          >
                            <span aria-hidden="true" className="log-body-chevron">
                              ›
                            </span>
                            {c.hasResponse ? size(c.responseBytes) : 'no body'}
                            <span className="visually-hidden">
                              {bodies.has(c.id) ? ' Hide' : ' Show'} what the pod answered
                            </span>
                          </button>
                        </td>
                      </tr>
                      {bodies.has(c.id) && <ResponseRow call={c} />}
                    </Fragment>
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
