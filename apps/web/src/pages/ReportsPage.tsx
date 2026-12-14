/* Report Library (Phase 4.4): the BI Publisher reports pods load reference
 * data from. Administrators add, edit, try and delete; analysts read. Each
 * report names the reference table it fills; its output must have that
 * table's columns. */

import { Badge, Button, ConfirmModal, cx, Modal, PageHeader, Panel, TableWrap } from '@charlie/ui';
import { useRef, useState } from 'react';

import { useSignedIn } from '../api/auth';
import { useCatalog, usePods } from '../api/core';
import { useLoad, useReportActions, useReports, type Report, type ReportCategory } from '../api/reports';
import { duration, plural, relTime } from '../lib/format';
import { useElapsed } from '../lib/useElapsed';
import { PageState } from '../lib/Loading';
import { batchKey, beginWork } from '../lib/liveWork';
import { quietly, useRun } from '../lib/useRun';
import { usePageShortcuts } from '../lib/shortcuts';
import { FIND, isFound, scrollToFound, useFound } from '../lib/useFound';
import { ReportForm } from '../features/reports/ReportForm';
import { CATEGORY_TABS, paramsText } from '../features/reports/report';

/* The library's own form, the catalog browser and the vocabulary of a
 * report all live beside the API client now, because a pod's page writes
 * reports too (`features/reports`). One copy, so the two places cannot
 * disagree about what a report is. */

function TryDialog({ report, onClose }: { report: Report; onClose: () => void }) {
  const pods = usePods();
  const { tryOn } = useReportActions();
  const run = useRun();
  const [podId, setPodId] = useState<number | null>(null);
  // A try runs the report, so it takes as long as the report does and goes
  // through the worker. The dialog watches the batch and shows its preview
  // when it arrives, rather than holding a request open for a quarter hour.
  const [watching, setWatching] = useState<number | null>(null);
  const chosen = podId ?? pods.data?.[0]?.id ?? null;
  const live = useLoad(chosen ?? 0, chosen === null ? null : watching);
  const load = live.data ?? null;
  const running = Boolean(load && !load.finished) || tryOn.isPending;
  const preview = load?.preview ?? null;
  const failed = load?.items.find((i) => i.status === 'Failed')?.error ?? load?.error ?? '';
  const waited = useElapsed(load?.startedAt ?? null, Boolean(load && !load.finished));

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Try ${report.name}`}
      size="large"
      foot={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button
            variant="primary"
            disabled={running || chosen === null}
            onClick={() =>
              chosen !== null &&
              quietly(
                run(async () => {
                  const queued = await tryOn.mutateAsync({ id: report.id, podId: chosen });
                  setWatching(queued.id);
                  // A quarter of an hour, on the worker, for one report:
                  // this dialog says to come back, and the island is what
                  // makes that true from whatever page they come back on.
                  beginWork({
                    key: batchKey(queued.id),
                    title: `Running ${report.name}`,
                    detail: pods.data?.find((p) => p.id === chosen)?.name ?? 'the pod',
                    where: `/reports?${FIND}=${encodeURIComponent(report.name)}`,
                    follow: { kind: 'load', id: queued.id, podId: chosen },
                    startedAt: new Date(queued.startedAt).getTime() || Date.now(),
                  });
                }),
              )
            }
          >
            {running ? 'Running…' : 'Run on the pod'}
          </Button>
        </>
      }
    >
      <div className="form-field">
        <label htmlFor="try_pod">Pod</label>
        <select id="try_pod" value={chosen ?? ''} onChange={(e) => setPodId(Number(e.target.value))}>
          {pods.data?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <span className="field-hint">A test run: the first rows, nothing stored. Ten to fifteen minutes.</span>
      </div>
      {running && (
        <div className="ref-batch is-running is-single">
          <div className="ref-batch-head">
            <span className="ref-dot" aria-hidden="true" />
            <span className="ref-batch-title">Running on the pod</span>
            <span className="ref-batch-count">{duration(waited)}</span>
          </div>
          <div className="ref-batch-bar" role="progressbar" aria-label={`Running ${report.name} on the pod`}>
            <div className="ref-batch-fill" style={{ width: '100%' }} />
          </div>
          <div className="ref-batch-note">BI Publisher reports no progress until it is done. You can close this.</div>
        </div>
      )}
      {!running && failed && <div className="jr-blocked">{failed}</div>}
      {preview && (
        <TableWrap label={`${report.name} preview`}>
          <table className="table">
            <thead>
              <tr>
                {preview.columns.map((c) => (
                  <th key={c.name} title={c.source && c.source !== c.name ? `Returned as ${c.source}` : undefined}>
                    {c.name}
                    <div className="rl-path dim">{c.type}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {preview.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((v, j) => (
                    <td key={j}>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="table-foot">
            <span className="dim">
              {preview.rows.length} of {preview.total} rows · <span className="mono">{preview.table}</span>
            </span>
          </div>
        </TableWrap>
      )}
    </Modal>
  );
}

export function ReportsPage() {
  const me = useSignedIn();
  const admin = me.role === 'admin';
  const reports = useReports();
  const modules = useCatalog();
  const { remove } = useReportActions();
  const run = useRun();
  const [editing, setEditing] = useState<Report | 'new' | null>(null);
  const [trying, setTrying] = useState<Report | null>(null);
  const [deleting, setDeleting] = useState<Report | null>(null);
  const [category, setCategory] = useState<ReportCategory | null>(null);
  /* The third level. `null` is every module; `0` is the reports that belong
     to none, which is a question worth asking on its own - it is the list of
     what still has to be filed. */
  const [moduleId, setModuleId] = useState<number | null>(null);
  const [text, setText] = useState('');
  // The report the console's search was looking for, if it opened this page.
  const [found] = useFound();
  // The box the page's `/` puts the caret in.
  const filterBox = useRef<HTMLInputElement | null>(null);
  /* The page's own keys: the button in its header, and the box that narrows
   * the list. An analyst may read the library but not add to it. */
  usePageShortcuts([
    ...(admin ? [{ key: 'n', label: 'Add report', run: () => setEditing('new') }] : []),
    { key: '/', label: 'Filter the reports', run: () => filterBox.current?.focus() },
  ]);

  const all = reports.data ?? [];
  const needle = text.trim().toLowerCase();
  /* Three narrowings, each independent of the others: a module, a category
     and what was typed. The counts on the category buttons are of what the
     module has already left, so they say what pressing one would really
     give rather than what it would give on a page nobody has narrowed. */
  const inModule = all.filter(
    (r) => moduleId === null || (moduleId === 0 ? r.moduleId === null : r.moduleId === moduleId),
  );
  const shown = inModule.filter(
    (r) =>
      (category === null || r.category === category) &&
      (!needle || [r.name, r.catalogPath, r.tableName, r.moduleName].join(' ').toLowerCase().includes(needle)),
  );

  return (
    <div className="page">
      <PageHeader
        title="Report Library"
        intro="BI Publisher reports, shared by every pod."
        actions={
          admin && (
            <Button variant="primary" onClick={() => setEditing('new')}>
              + Add report
            </Button>
          )
        }
      />
      {reports.data ? (
        <>
          <div className="cloud-toolbar">
            <input
              aria-label="Filter the reports"
              placeholder="Filter by name, path or table…"
              ref={filterBox}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            {/* Module first: it is the widest of the three, and the one a
                person usually knows before anything else about the report
                they are after. */}
            <select
              className="rl-module"
              aria-label="Module"
              value={moduleId === null ? '' : String(moduleId)}
              onChange={(e) => setModuleId(e.target.value === '' ? null : Number(e.target.value))}
            >
              <option value="">Every module</option>
              {(modules.data ?? []).map((m) => (
                <option key={m.id} value={String(m.id)}>
                  {m.name} ({all.filter((r) => r.moduleId === m.id).length})
                </option>
              ))}
              {all.some((r) => r.moduleId === null) && (
                <option value="0">No module ({all.filter((r) => r.moduleId === null).length})</option>
              )}
            </select>
            <div className="view-toggle rl-cats" role="group" aria-label="Category">
              {[{ id: null, label: 'All' }, ...CATEGORY_TABS].map((tab) => (
                <button
                  type="button"
                  key={tab.label}
                  className={cx('view-opt', category === tab.id && 'active')}
                  aria-pressed={category === tab.id}
                  onClick={() => setCategory(tab.id)}
                >
                  {tab.label}{' '}
                  <span className="rl-cat-n">
                    {tab.id === null ? inModule.length : inModule.filter((r) => r.category === tab.id).length}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <Panel>
            <TableWrap label="Reports">
              <table className="table">
                <thead>
                  <tr>
                    <th>Report</th>
                    <th>Module</th>
                    <th>Type</th>
                    <th>Parameters</th>
                    <th>Table</th>
                    <th>Format</th>
                    <th>Added</th>
                    {admin && (
                      <th>
                        <span className="visually-hidden">Actions</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => {
                    const params = Object.keys(r.params).length;
                    const marked = isFound(found, r.name);
                    return (
                      // The one the console's search was looking for, where
                      // the page was opened that way: marked, and scrolled to.
                      <tr key={r.id} className={cx(marked && 'is-found')} ref={scrollToFound(marked)}>
                        <td className="rl-report">
                          <div className="rl-name">{r.name}</div>
                          <div className="rl-path mono">{r.catalogPath}</div>
                        </td>
                        <td>{r.moduleName || <span className="dim rl-no-module">No module</span>}</td>
                        <td>
                          <span className={cx('rl-type', `is-${r.category}`)}>
                            {CATEGORY_TABS.find((c) => c.id === r.category)?.one}
                          </span>
                        </td>
                        <td>
                          {params ? (
                            <>
                              {params}
                              <div className="rl-path mono">{paramsText(r.params)}</div>
                            </>
                          ) : (
                            <span className="dim">None</span>
                          )}
                        </td>
                        <td>
                          <div className="mono">{r.tableName}</div>
                          <div className="rl-path dim">
                            {r.columns.length ? plural(r.columns.length, 'column') : 'Not run yet'}
                          </div>
                        </td>
                        <td>
                          <Badge>{r.attributeFormat.toUpperCase()}</Badge>
                        </td>
                        <td className="dim">
                          {relTime(r.createdAt)}
                          {r.createdBy && ` · ${r.createdBy}`}
                        </td>
                        {admin && (
                          <td className="right">
                            <div className="rl-actions">
                              <Button size="sm" variant="primary" onClick={() => setTrying(r)}>
                                Try
                              </Button>
                              <Button size="sm" onClick={() => setEditing(r)}>
                                Edit
                              </Button>
                              <Button size="sm" variant="danger" onClick={() => setDeleting(r)}>
                                Delete
                              </Button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                  {!shown.length && (
                    <tr>
                      <td colSpan={admin ? 7 : 6} className="empty-note">
                        {all.length
                          ? 'No reports match that filter.'
                          : `No reports yet. ${
                              admin
                                ? 'Add the BI Publisher reports that return lookups, legislations and other reference data.'
                                : 'An administrator adds them.'
                            }`}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </TableWrap>
          </Panel>
        </>
      ) : (
        <PageState error={reports.error} />
      )}
      {editing && <ReportForm report={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
      {trying && <TryDialog report={trying} onClose={() => setTrying(null)} />}
      {deleting && (
        <ConfirmModal
          open
          onOpenChange={(open) => !open && setDeleting(null)}
          title="Delete report"
          confirmLabel="Delete report"
          danger
          onConfirm={() => run(() => remove.mutateAsync(deleting.id), `Deleted ${deleting.name}`)}
        >
          Delete <b>{deleting.name}</b>? The reference data every pod loaded from it goes too.
        </ConfirmModal>
      )}
    </div>
  );
}
