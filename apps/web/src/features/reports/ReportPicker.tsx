/* Choosing which of the library's reports to load into one pod, and fixing
 * one of them while you are there.
 *
 * A pod loads reference data from several reports, and a customer holds more
 * than one of some kinds: two lookup reports written by two consultants is
 * ordinary, and each fills a table of its own. Loading them one tile at a
 * time made each its own batch, which is the thing a batch exists to avoid -
 * reports in one batch share a `batchAt`, and that stamp is what lets the
 * tables they fill claim to be in step with each other. So the choice is
 * made here, for all of them at once, and handed to one batch.
 *
 * Editing a report is here rather than only on the Report Library page
 * because this is where somebody discovers a report is misnamed or pointed
 * at the wrong catalog path: at the moment they are trying to load it.
 * Sending them to another page to fix it and come back loses the selection
 * they had made. The form is the Report Library's own (`ReportForm`), so
 * there is one idea of what a report is. Adding a report belongs to the
 * library itself: this dialog chooses among the reports that exist.
 *
 * Delete here is the pod's, not the library's: it throws away the rows this
 * pod holds from that report, which is what somebody looking at a stale or
 * wrongly-loaded table wants. The report itself, and every other pod's copy
 * of it, is untouched.
 */

import { Button, ConfirmModal, cx, EmptyNote, Modal, TableWrap } from '@charlie/ui';
import { useMemo, useState } from 'react';

import { type Load, type Reference, type Report, type ReportCategory } from '../../api/reports';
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
  onLoadAll,
  onClear,
  onClose,
}: {
  podName: string;
  reports: Report[];
  /** What this pod already holds, by table, so a row can say so. */
  loaded: Reference[] | undefined;
  admin: boolean;
  busy: boolean;
  blockedReason?: string;
  /** Starts a batch. The caller reports how it went, so this does not. */
  onLoad: (reportIds: number[]) => Promise<Load>;
  /** Every lookup and mandatory-fields report, as one batch. */
  onLoadAll: () => Promise<Load>;
  /** Throws away what this pod holds from one report. */
  onClear: (reportId: number) => Promise<unknown>;
  onClose: () => void;
}) {
  const run = useRun();
  const [picked, setPicked] = useState<ReadonlySet<number>>(() => new Set());
  const [filter, setFilter] = useState('');
  const [tab, setTab] = useState<ReportCategory | 'all'>('all');
  const [editing, setEditing] = useState<Report | null>(null);
  const [clearing, setClearing] = useState<Report[] | null>(null);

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
  // The ticked reports this pod actually holds something from: the only
  // ones a delete has anything to do.
  const chosenHeld = chosen.filter((r) => held.has(r.tableName));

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

  /* Every way of starting a batch ends the same: the dialog closes and the
   * pod's page shows the batch running. The toast is the caller's - wrapping
   * these in `run` as well announced one load twice. */
  const starting = (batch: Promise<Load>) => quietly(batch.then(onClose));
  // The one report being cleared, when it is one: the confirm names its
  // table rather than counting to one.
  const clearingOne = clearing?.length === 1 ? clearing[0] : undefined;

  /* One report or a ticked set, by the same path: deleted one at a time, so
   * a failure half way through leaves the rest of them where they are. Each
   * one that goes loses its tick, which is how far it got - what stays
   * ticked is what the pod still holds. */
  function clear(going: Report[]) {
    const [first] = going;
    const done: Report[] = [];
    return run(
      async () => {
        for (const report of going) {
          await onClear(report.id);
          done.push(report);
        }
      },
      first && going.length === 1
        ? `Deleted what ${podName} held from ${first.name}`
        : `Deleted what ${podName} held from ${plural(going.length, 'report')}`,
    ).finally(() => setPicked((was) => new Set([...was].filter((id) => !done.some((r) => r.id === id)))));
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
            : 'Tick the reports to load, or load every lookup and mandatory-fields report as one batch.'}
        </span>
      }
      foot={
        <div className="rp-foot">
          {/* What the ticks are for, beyond loading: the pod's copy of every
           * one of them, gone in a single confirmation. */}
          {chosenHeld.length > 0 && (
            <Button variant="danger" onClick={() => setClearing(chosenHeld)}>
              Delete loaded data ({chosenHeld.length})
            </Button>
          )}
          <Button onClick={onClose}>Close</Button>
          {/* One load button. With nothing ticked it loads the set a pod
           * normally wants - every lookup and mandatory-fields report, as
           * one batch - and with ticks it loads those. The label says
           * which, so neither is a surprise. */}
          <Button
            variant="primary"
            onClick={() => starting(chosen.length ? onLoad(chosen.map((r) => r.id)) : onLoadAll())}
            disabled={busy || !reports.length}
            blockedReason={blockedReason}
          >
            {busy
              ? 'Loading…'
              : chosen.length
                ? `Load ${plural(chosen.length, 'report')}`
                : 'Load lookups and mandatory fields'}
          </Button>
        </div>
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
      </div>

      {shown.length === 0 ? (
        <EmptyNote>
          {reports.length === 0
            ? 'No reports in the Report Library yet.'
            : 'No report matches. Clear the filter to see the rest.'}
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
                          {/* One report, run now: what the row says it holds
                           * is a moment in the past, and this is how it
                           * catches up without picking anything. */}
                          <Button
                            size="sm"
                            onClick={() => starting(onLoad([report.id]))}
                            disabled={busy}
                            blockedReason={blockedReason}
                            title={have ? `Run ${report.name} again and replace what this pod holds` : undefined}
                          >
                            Sync
                          </Button>
                          <Button size="sm" onClick={() => setEditing(report)}>
                            Edit
                          </Button>
                          {have && (
                            <Button size="sm" variant="danger" onClick={() => setClearing([report])}>
                              Delete
                            </Button>
                          )}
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

      {editing && <ReportForm report={editing} onClose={() => setEditing(null)} />}
      {clearing && (
        <ConfirmModal
          open
          onOpenChange={(open) => !open && setClearing(null)}
          title={clearingOne ? 'Delete loaded data' : `Delete loaded data from ${clearing.length} reports`}
          confirmLabel="Delete the data"
          danger
          // It throws on failure, so the dialog stays open and says why.
          onConfirm={() => clear(clearing)}
        >
          Throw away the{' '}
          {plural(
            clearing.reduce((rows, r) => rows + (held.get(r.tableName)?.rows ?? 0), 0),
            'row',
          )}{' '}
          <b>{podName}</b> holds in <b>{clearingOne ? clearingOne.tableName : plural(clearing.length, 'table')}</b>?{' '}
          {clearingOne ? 'The report stays' : 'The reports stay'} in the library and other pods keep theirs; loading{' '}
          {clearingOne ? 'it' : 'them'} again on this pod brings the data back.
        </ConfirmModal>
      )}
    </Modal>
  );
}
