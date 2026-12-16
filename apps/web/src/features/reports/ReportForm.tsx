/* Adding and editing one BI Publisher report, and browsing a pod's catalog
 * to find it.
 *
 * Extracted from `pages/ReportsPage` because the Report Library is no longer
 * the only place a report is written: a pod's page chooses which reports to
 * load and lets them be added and edited where that choice is being made,
 * so somebody who finds a report missing while loading a pod does not have
 * to leave for another page and come back. One copy, so the two cannot
 * disagree about what a report is.
 */

import { Button, EmptyNote, Modal } from '@charlie/ui';
import { useState, type FormEvent } from 'react';

// The HDL Library's modules. Aliased because `useCatalog` already means
// the pod's BI Publisher folders in this file, which is a different tree.
import { useCatalog as useHdlCatalog, usePods } from '../../api/core';
import {
  useCatalog,
  useReportActions,
  useTargets,
  type Report,
  type ReportAttributeFormat,
  type ReportCategory,
  type ReportInput,
} from '../../api/reports';
import { SaveLine } from '../../lib/SaveLine';
import { useAutosave } from '../../lib/useAutosave';
import { quietly, useRun } from '../../lib/useRun';
import { ATTRIBUTE_FORMATS, CATEGORY_TABS, paramsText, parseParams } from './report';

/** Walk a pod's catalog and pick a report; its path comes back. */
export function CatalogBrowser({ onPick, onClose }: { onPick: (path: string) => void; onClose: () => void }) {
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

export function ReportForm({
  report,
  category,
  onClose,
}: {
  report?: Report;
  /** What a new report is filed under before anybody changes it. The pod's
   *  page opens this from a list of lookup reports, so a report added there
   *  is a lookup unless its author says otherwise. */
  category?: ReportCategory;
  onClose: () => void;
}) {
  const targets = useTargets();
  const modules = useHdlCatalog();
  const { save } = useReportActions();
  const run = useRun();
  const [form, setForm] = useState({
    name: report?.name ?? '',
    catalogPath: report?.catalogPath ?? '',
    category: report?.category ?? category ?? ('lookup' as ReportCategory),
    // '' is "no module": kept as a string because that is what a <select>
    // holds, and turned back into null on the way out.
    moduleId: report?.moduleId == null ? '' : String(report.moduleId),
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
    moduleId: values.moduleId === '' ? null : Number(values.moduleId),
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
            {CATEGORY_TABS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="rep_module">Module</label>
          {/* The HDL Library's own modules, not a word typed here: the two
              cannot drift apart, and a module renamed there is renamed on
              every report that names it. */}
          <select
            id="rep_module"
            value={form.moduleId}
            onChange={(e) => {
              set('moduleId')(e);
              keep({ moduleId: e.target.value });
            }}
          >
            <option value="">Global</option>
            {(modules.data ?? []).map((m) => (
              <option key={m.id} value={String(m.id)}>
                {m.name}
              </option>
            ))}
          </select>
          {modules.data?.length === 0 && <span className="field-hint">The HDL Library has no modules yet.</span>}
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
