/* Report Library (Phase 4.4): the BI Publisher reports pods load reference
 * data from. Administrators add, edit, try and delete; analysts read. Each
 * report names the reference table it fills; its output must have that
 * table's columns. */

import { Badge, Button, ConfirmModal, cx, EmptyNote, Modal, PageHeader, Panel, StatCard, TableWrap } from '@charlie/ui';
import { useRef, useState, type FormEvent } from 'react';

import { useSignedIn } from '../api/auth';
import { usePods } from '../api/core';
import {
  useCatalog,
  useLoad,
  useReportActions,
  useReports,
  useTargets,
  type Report,
  type ReportAttributeFormat,
  type ReportCategory,
  type ReportInput,
} from '../api/reports';
import { duration, plural, relTime } from '../lib/format';
import { useElapsed } from '../lib/useElapsed';
import { PageState } from '../lib/Loading';
import { SaveLine } from '../lib/SaveLine';
import { useAutosave } from '../lib/useAutosave';
import { batchKey, beginWork } from '../lib/liveWork';
import { quietly, useRun } from '../lib/useRun';
import { usePageShortcuts } from '../lib/shortcuts';
import { FIND, isFound, scrollToFound, useFound } from '../lib/useFound';

const CATEGORIES: ReportCategory[] = ['lookup', 'mandatory', 'validation'];
/** The tabs use the plural; a report's type in the table, the singular. */
const CATEGORY_TABS: Array<{ id: ReportCategory; label: string; one: string }> = [
  { id: 'validation', label: 'Validations', one: 'Validation' },
  { id: 'lookup', label: 'Lookups', one: 'Lookup' },
  { id: 'mandatory', label: 'Mandatory fields', one: 'Mandatory fields' },
];
const ATTRIBUTE_FORMATS: ReportAttributeFormat[] = ['xlsx', 'csv'];

/** "P_ACTIVE=Y, P_BG=Global" <-> {P_ACTIVE: 'Y', P_BG: 'Global'} */
const paramsText = (params: Record<string, string>) =>
  Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');
const parseParams = (text: string): Record<string, string> =>
  Object.fromEntries(
    text
      .split(',')
      .map((pair) => pair.split('='))
      .filter(([k]) => k?.trim())
      .map(([k, ...v]) => [k!.trim(), v.join('=').trim()]),
  );

/** Walk a pod's catalog and pick a report; its path comes back. */
function CatalogBrowser({ onPick, onClose }: { onPick: (path: string) => void; onClose: () => void }) {
  const pods = usePods();
  const [podId, setPodId] = useState<number | null>(null);
  const [path, setPath] = useState('/');
  const chosen = podId ?? pods.data?.[0]?.id ?? null;
  const listing = useCatalog(chosen, path);
  const up = path === '/' ? null : path.slice(0, path.lastIndexOf('/')) || '/';
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title="Browse the catalog"
      size="large"
      foot={<Button onClick={onClose}>Cancel</Button>}
    >
      <div className="form-grid">
        <div className="form-field">
          <label htmlFor="cat_pod">Pod</label>
          <select id="cat_pod" value={chosen ?? ''} onChange={(e) => setPodId(Number(e.target.value))}>
            {pods.data?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div className="form-field">
          <span className="field-hint mono">{path}</span>
        </div>
      </div>
      <div className="catalog-list" role="list" aria-label="Catalog">
        {up !== null && (
          <button type="button" className="catalog-item" onClick={() => setPath(up)}>
            ↑ Up
          </button>
        )}
        {listing.data?.map((item) => (
          <button
            type="button"
            key={item.path}
            className="catalog-item"
            onClick={() => (item.kind === 'folder' ? setPath(item.path) : (onPick(item.path), onClose()))}
          >
            <span aria-hidden="true">{item.kind === 'folder' ? '▸' : '▤'}</span> {item.name}
          </button>
        ))}
        {listing.data?.length === 0 && <EmptyNote>Nothing here.</EmptyNote>}
        {listing.error && <EmptyNote>{listing.error.message}</EmptyNote>}
        {listing.isPending && chosen !== null && <EmptyNote>Asking the pod…</EmptyNote>}
      </div>
    </Modal>
  );
}

function ReportForm({ report, onClose }: { report?: Report; onClose: () => void }) {
  const targets = useTargets();
  const { save } = useReportActions();
  const run = useRun();
  const [form, setForm] = useState({
    name: report?.name ?? '',
    catalogPath: report?.catalogPath ?? '',
    category: report?.category ?? ('lookup' as ReportCategory),
    attributeFormat: report?.attributeFormat ?? 'xlsx',
    tableName: report?.tableName ?? '',
    params: paramsText(report?.params ?? {}),
  });
  const set = (field: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [field]: e.target.value });
  const target = targets.data?.find((t) => t.name === form.tableName);
  const [browsing, setBrowsing] = useState(false);
  const title = report ? `Edit ${report.name}` : 'Add report';

  const body = (values: typeof form): ReportInput & { id?: number } => ({
    ...values,
    tableName: values.tableName.trim() || null,
    params: parseParams(values.params),
    id: report?.id,
  });

  /* A report that exists writes itself: what it is called, where it lives in
     the catalog and what it is run with are edits to it, and running it is a
     separate act. A new one is added by the button - there is nothing to
     edit until there is a report. */
  const auto = useAutosave({
    initial: form,
    can: (values) => (values.name.trim() ? '' : 'a report needs a name'),
    save: (values: typeof form) => save.mutateAsync(body(values)),
  });
  const autosaves = !!report;
  const keep = (next: Partial<typeof form> = {}) => {
    if (autosaves) auto.flush({ ...form, ...next });
  };

  function close() {
    keep();
    onClose();
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    quietly(run(() => save.mutateAsync(body(form)), `Added ${form.name}`).then(onClose));
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      title={title}
      footLeft={autosaves ? <SaveLine state={auto.state} idle="Saves as you leave each field" /> : undefined}
      foot={
        <>
          <Button onClick={close}>{report ? 'Close' : 'Cancel'}</Button>
          {!report && (
            <Button variant="primary" onClick={() => submit()} disabled={save.isPending}>
              Add report
            </Button>
          )}
        </>
      }
    >
      <form className="form-grid" onSubmit={submit}>
        <div className="form-field full">
          <label htmlFor="rep_name">Name</label>
          <input
            id="rep_name"
            value={form.name}
            onChange={set('name')}
            onBlur={() => keep()}
            placeholder="Legislations"
            autoFocus
          />
        </div>
        <div className="form-field full">
          <label htmlFor="rep_path">Catalog path</label>
          <input
            id="rep_path"
            className="mono"
            value={form.catalogPath}
            onChange={set('catalogPath')}
            onBlur={() => keep()}
            placeholder="/Custom/Charlie/Legislations.xdo"
          />
          <Button size="sm" onClick={() => setBrowsing(true)}>
            Browse the catalog…
          </Button>
        </div>
        <div className="form-field">
          <label htmlFor="rep_cat">Category</label>
          <select
            id="rep_cat"
            value={form.category}
            onChange={(e) => {
              set('category')(e);
              keep({ category: e.target.value as ReportCategory });
            }}
          >
            {CATEGORIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="rep_format">Attribute format</label>
          <select
            id="rep_format"
            value={form.attributeFormat}
            onChange={(e) => {
              set('attributeFormat')(e);
              keep({ attributeFormat: e.target.value as ReportAttributeFormat });
            }}
          >
            {ATTRIBUTE_FORMATS.map((format) => (
              <option key={format} value={format}>
                {format.toUpperCase()}
              </option>
            ))}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="rep_target">Table</label>
          <input
            id="rep_target"
            className="mono"
            list="rep_target_options"
            value={form.tableName}
            onChange={set('tableName')}
            onBlur={() => keep()}
            placeholder={report ? '' : 'rpt_…'}
          />
          <datalist id="rep_target_options">
            {targets.data?.map((t) => (
              <option key={t.name} value={t.name} />
            ))}
          </datalist>
          <span className="field-hint">
            {form.tableName
              ? `Rules read this report's rows as ${form.tableName}.`
              : 'Left empty, it is named after the report — rules read it by that name.'}
          </span>
        </div>
        <div className="form-field full">
          <label htmlFor="rep_params">Parameters</label>
          <input
            id="rep_params"
            value={form.params}
            onChange={set('params')}
            onBlur={() => keep()}
            placeholder="P_ACTIVE=Y, P_BG=Global"
          />
          {target ? (
            <span className="field-hint">
              <span className="mono">{target.name}</span> is a built-in table, so its columns{' '}
              <span className="mono">{target.columns.map((c) => c.name).join(', ')}</span> keep their types. Anything
              else the report returns is added; a column it leaves out comes back empty.
            </span>
          ) : (
            <span className="field-hint">
              The table takes whatever columns the report returns (case and spaces don&apos;t matter).
            </span>
          )}
          {report && report.columns.length > 0 && (
            <span className="field-hint">
              Last run returned{' '}
              <span className="mono">{report.columns.map((c) => `${c.name} ${c.type}`).join(', ')}</span>.
            </span>
          )}
        </div>
        <button type="submit" hidden />
      </form>
      {browsing && (
        <CatalogBrowser
          onPick={(path) => {
            setForm((f) => ({ ...f, catalogPath: path }));
            keep({ catalogPath: path }); // picking one is the act itself
          }}
          onClose={() => setBrowsing(false)}
        />
      )}
    </Modal>
  );
}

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
        <span className="field-hint">
          Runs the report and shows its first rows, as the table it fills. No rows are stored. A report can take ten to
          fifteen minutes.
        </span>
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
          <div className="ref-batch-note">
            BI Publisher says nothing until the report is done, so there is no progress to show — only how long it has
            been going. You can close this and come back.
          </div>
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
  const { remove } = useReportActions();
  const run = useRun();
  const [editing, setEditing] = useState<Report | 'new' | null>(null);
  const [trying, setTrying] = useState<Report | null>(null);
  const [deleting, setDeleting] = useState<Report | null>(null);
  const [category, setCategory] = useState<ReportCategory | null>(null);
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
  const shown = all.filter(
    (r) =>
      (category === null || r.category === category) &&
      (!needle || [r.name, r.catalogPath, r.tableName].join(' ').toLowerCase().includes(needle)),
  );
  const newest = all.reduce<Report | null>((a, r) => (!a || r.createdAt > a.createdAt ? r : a), null);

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
          <div className="stat-grid">
            <StatCard title="Reports" value={all.length} />
            <StatCard title="Parameters" value={all.reduce((n, r) => n + Object.keys(r.params).length, 0)} />
            <StatCard title="Tables filled" value={new Set(all.map((r) => r.tableName)).size} />
            <StatCard
              title="Last added"
              value={newest ? relTime(newest.createdAt) : '—'}
              sub={newest ? `${newest.name}, by ${newest.createdBy}` : undefined}
            />
          </div>
          <div className="cloud-toolbar">
            <input
              aria-label="Filter the reports"
              placeholder="Filter by name, path or table…"
              ref={filterBox}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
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
                    {tab.id === null ? all.length : all.filter((r) => r.category === tab.id).length}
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
                        <td>
                          <div className="rl-name">{r.name}</div>
                          <div className="rl-path mono">{r.catalogPath}</div>
                        </td>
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
          Delete <b>{deleting.name}</b>? Reference data already loaded from it stays with each pod.
        </ConfirmModal>
      )}
    </div>
  );
}
