/* Choosing which of the library's reports to load into one pod, and keeping
 * the library itself while you are there.
 *
 * A pod loads reference data from several reports, and a customer holds more
 * than one of some kinds: two lookup reports written by two consultants is
 * ordinary, and each fills a table of its own. Loading them one tile at a
 * time made each its own batch, which is the thing a batch exists to avoid -
 * reports in one batch share a `batchAt`, and that stamp is what lets the
 * tables they fill claim to be in step with each other. So the choice is
 * made here, for all of them at once, and handed to one batch.
 *
 * The library's own CRUD is here rather than only on the Report Library page
 * because this is where somebody discovers a report is missing, misnamed or
 * pointed at the wrong catalog path: at the moment they are trying to load
 * it. Sending them to another page to fix it and come back loses the
 * selection they had made. The form is the Report Library's own
 * (`ReportForm`), so there is one idea of what a report is.
 */

import { Button, ConfirmModal, cx, EmptyNote, Modal, TableWrap } from '@charlie/ui';
import { useMemo, useState } from 'react';

import { useReportActions, type Load, type Reference, type Report, type ReportCategory } from '../../api/reports';
import { plural, relTime } from '../../lib/format';
import { quietly, useRun } from '../../lib/useRun';
import { ReportForm } from './ReportForm';
import { CATEGORY_TABS } from './report';

/** Which reports a pod's page offers to load, newest choice first. */
export function ReportPicker({
  podName,
  reports,
  loaded,
  admin,
  busy,
  blockedReason,
  onLoad,
  onClose,
}: {
  podName: string;
  reports: Report[];
  /** What this pod already holds, by table, so a row can say so. */
  loaded: Reference[] | undefined;
  admin: boolean;
  busy: boolean;
  blockedReason?: string;
  onLoad: (reportIds: number[]) => Promise<Load>;
  onClose: () => void;
}) {
  const run = useRun();
  const { remove } = useReportActions();
  const [picked, setPicked] = useState<ReadonlySet<number>>(() => new Set());
  const [filter, setFilter] = useState('');
  const [tab, setTab] = useState<ReportCategory | 'all'>('all');
  const [editing, setEditing] = useState<Report | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Report | null>(null);

  const held = useMemo(() => new Map((loaded ?? []).map((r) => [r.table, r])), [loaded]);
  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return reports.filter(
      (r) =>
        (tab === 'all' || r.category === tab) &&
        (!needle || `${r.name} ${r.catalogPath} ${r.tableName}`.toLowerCase().includes(needle)),
    );
  }, [reports, tab, filter]);

  // Only what is both picked and still on screen: narrowing the filter after
  // choosing must not quietly load a report nobody can see.
  const chosen = shown.filter((r) => picked.has(r.id));
  const allShown = shown.length > 0 && chosen.length === shown.length;

  const toggle = (id: number) =>
    setPicked((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const toggleAll = () =>
    setPicked((was) => {
      const next = new Set(was);
      for (const r of shown)
        if (allShown) next.delete(r.id);
        else next.add(r.id);
      return next;
    });

  function load() {
    const ids = chosen.map((r) => r.id);
    if (!ids.length) return;
    quietly(
      run<Load>(
        () => onLoad(ids),
        (next) => `Loading ${plural(next.total, 'report')} into ${podName}`,
      ).then(onClose),
    );
  }

  return (
    <Modal
      open
      size="large"
      onOpenChange={(open) => !open && onClose()}
      title={`Reference data — ${podName}`}
      footLeft={
        <span className="field-hint">
          {chosen.length
            ? `${plural(chosen.length, 'report')} chosen — they load as one batch, so the tables they fill are in step.`
            : 'Pick the reports to load. Anything picked together loads as one batch.'}
        </span>
      }
      foot={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" onClick={load} disabled={busy || !chosen.length} blockedReason={blockedReason}>
            {busy ? 'Loading…' : chosen.length ? `Load ${plural(chosen.length, 'report')}` : 'Load'}
          </Button>
        </>
      }
    >
      <div className="cloud-toolbar">
        <input
          aria-label="Filter the reports"
          placeholder="Filter by name, path or table…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <div className="view-toggle rl-cats" role="group" aria-label="Category">
          {[{ id: 'all' as const, label: 'All' }, ...CATEGORY_TABS].map((t) => (
            <button
              type="button"
              key={t.label}
              className={cx('view-opt', tab === t.id && 'active')}
              aria-pressed={tab === t.id}
              onClick={() => setTab(t.id)}
            >
              {t.label}{' '}
              <span className="rl-cat-n">
                {t.id === 'all' ? reports.length : reports.filter((r) => r.category === t.id).length}
              </span>
            </button>
          ))}
        </div>
        {admin && (
          <Button size="sm" onClick={() => setAdding(true)}>
            Add report
          </Button>
        )}
      </div>

      {shown.length === 0 ? (
        <EmptyNote>
          {reports.length === 0
            ? 'No reports in the Report Library yet.'
            : 'No report matches. Clear the filter, or add one.'}
        </EmptyNote>
      ) : (
        <TableWrap label={`Reports to load into ${podName}`}>
          <table className="table">
            <thead>
              <tr>
                <th className="pick-cell">
                  <input
                    type="checkbox"
                    checked={allShown}
                    onChange={toggleAll}
                    aria-label={allShown ? 'Clear every report shown' : 'Choose every report shown'}
                  />
                </th>
                <th>Report</th>
                <th>Type</th>
                <th>Table</th>
                <th>This pod</th>
                {admin && <th>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((report) => {
                const have = held.get(report.tableName);
                const on = picked.has(report.id);
                const one = CATEGORY_TABS.find((t) => t.id === report.category)?.one ?? report.category;
                return (
                  <tr key={report.id} className={cx(on && 'is-picked')}>
                    <td className="pick-cell">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => toggle(report.id)}
                        aria-label={`Load ${report.name}`}
                      />
                    </td>
                    <td>
                      <div className="rl-name">{report.name}</div>
                      <div className="rl-path mono">{report.catalogPath}</div>
                    </td>
                    <td>
                      <span className={cx('rl-type', `is-${report.category}`)}>{one}</span>
                    </td>
                    <td className="mono dim">{report.tableName}</td>
                    <td>
                      {have ? (
                        <>
                          {plural(have.rows, 'row')}
                          <div className="dim">{relTime(have.loadedAt)}</div>
                        </>
                      ) : (
                        <span className="dim">Not loaded</span>
                      )}
                    </td>
                    {admin && (
                      // The flex box goes inside the cell, not on it: a td
                      // told to be a flex container stops being a table cell,
                      // so the row's background no longer paints behind it.
                      <td className="right">
                        <div className="rl-actions">
                          <Button size="sm" onClick={() => setEditing(report)}>
                            Edit
                          </Button>
                          <Button size="sm" variant="danger" onClick={() => setRemoving(report)}>
                            Delete
                          </Button>
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}

      {adding && <ReportForm category={tab === 'all' ? 'lookup' : tab} onClose={() => setAdding(false)} />}
      {editing && <ReportForm report={editing} onClose={() => setEditing(null)} />}
      {removing && (
        <ConfirmModal
          open
          title={`Delete ${removing.name}?`}
          confirmLabel="Delete"
          danger
          onOpenChange={(open) => !open && setRemoving(null)}
          onConfirm={() => {
            const gone = removing;
            setRemoving(null);
            // Its selection goes with it, so a deleted report cannot be in
            // the set the Load button is about to send.
            setPicked((was) => {
              const next = new Set(was);
              next.delete(gone.id);
              return next;
            });
            quietly(run(() => remove.mutateAsync(gone.id), `Deleted ${gone.name}`));
          }}
        >
          Rules that read <span className="mono">{removing.tableName}</span> will have nothing to read, and the
          reference data pods loaded from it goes with it.
        </ConfirmModal>
      )}
    </Modal>
  );
}
