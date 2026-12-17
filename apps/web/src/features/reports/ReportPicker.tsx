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
 * What it offers is the pod's own reports, not the library: the set is
 * chosen in `ReportChooser`, behind the Add reports button at the top, and
 * this dialog is for what a pod does with them. The two jobs are separate
 * on purpose - deciding what an environment is for happens once, loading
 * what it holds happens every time the customer's data moves on.
 *
 * Nothing here edits a report, and nothing here deletes one. A report
 * belongs to the library and is changed there, so that one report means
 * one thing wherever it is seen; this dialog does not rename one and does
 * not take one out of the library.
 *
 * What its Delete takes away is the pod's: the report comes off this pod's
 * list and the rows this pod loaded from it go with it. The report is
 * still in the library, other pods keep theirs, and Add reports puts it
 * back - so this is the undo for having added the wrong one, and the way
 * out for a table nobody wants loaded here any more.
 */

import { Button, ConfirmModal, cx, EmptyNote, Modal, TableWrap } from '@charlie/ui';
import { useMemo, useState } from 'react';

import { type Load, type Reference, type Report } from '../../api/reports';
import { plural, relTime } from '../../lib/format';
import { quietly, useRun } from '../../lib/useRun';
import { useReportFilter } from './filter';
import { ReportFilters } from './ReportFilters';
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
  onClear,
  onRemove,
  onAddReports,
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
  /** Throws away what this pod holds from one report. */
  onClear: (reportId: number) => Promise<unknown>;
  /** Takes reports off this pod: the whole set it keeps, replacing the old
   *  one. Absent for anyone who may load from the pod but not decide what
   *  it is for, which is the same hand that may add them. */
  onRemove?: (reportIds: number[]) => Promise<unknown>;
  /** Opens the library, to change which reports this pod has. Absent for
   *  anyone who may load from the pod but not decide what it is for. */
  onAddReports?: () => void;
  onClose: () => void;
}) {
  const run = useRun();
  const [picked, setPicked] = useState<ReadonlySet<number>>(() => new Set());
  // The same three narrowings the library has. A pod with a short list
  // hardly needs them; one that loads thirty reports across four modules
  // needs them as much as the library does.
  const filter = useReportFilter(reports);
  const [going, setGoing] = useState<Report[] | null>(null);

  const held = useMemo(() => new Map((loaded ?? []).map((r) => [r.table, r])), [loaded]);
  const { shown } = filter;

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

  /* Every way of starting a batch ends the same: the dialog closes and the
   * pod's page shows the batch running. The toast is the caller's - wrapping
   * these in `run` as well announced one load twice. */
  const starting = (batch: Promise<Load>) => quietly(batch.then(onClose));
  // The one report going, when it is one: the confirm names it rather
  // than counting to one.
  const goingOne = going?.length === 1 ? going[0] : undefined;
  const goingRows = (going ?? []).reduce((rows, r) => rows + (held.get(r.tableName)?.rows ?? 0), 0);

  /* One report or a ticked set, by the same path. The pod's rows go first
   * and the pod's list second, because the list is what this dialog shows:
   * a report taken off it before its data was thrown away would leave rows
   * nothing on this screen could reach to throw away. The other order fails
   * the safer way - the report is still here, with nothing loaded, and
   * syncing it fills it again. */
  function remove(leaving: Report[]) {
    const ids = leaving.map((r) => r.id);
    const [first] = leaving;
    return run(
      async () => {
        for (const report of leaving) if (held.has(report.tableName)) await onClear(report.id);
        await onRemove?.(ids);
      },
      first && leaving.length === 1
        ? `Removed ${first.name} from ${podName}`
        : `Removed ${plural(leaving.length, 'report')} from ${podName}`,
    ).finally(() => setPicked((was) => new Set([...was].filter((id) => !ids.includes(id)))));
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
            ? `${plural(chosen.length, 'report')} chosen — one batch, so their tables are in step.`
            : 'Tick the reports to sync.'}
        </span>
      }
      foot={
        <div className="rp-foot">
          {/* The other thing the ticks are for. It reads the same as the
           * Delete on a row and does the same thing to each of them. */}
          {onRemove && chosen.length > 0 && (
            <Button variant="danger" onClick={() => setGoing(chosen)}>
              Delete {plural(chosen.length, 'report')}
            </Button>
          )}
          <Button onClick={onClose}>Close</Button>
          {/* Only what has been ticked, and only while something has been.
           * There was a second thing this button did with nothing ticked -
           * sync every lookup and mandatory-fields report the pod had - and
           * one button that runs a different batch depending on what is
           * ticked is a button somebody has to read before pressing. With
           * nothing ticked there is nothing to sync, so the dialog offers
           * the way out and nothing else. */}
          {chosen.length > 0 && (
            <Button
              variant="primary"
              onClick={() => starting(onLoad(chosen.map((r) => r.id)))}
              disabled={busy}
              blockedReason={blockedReason}
            >
              {busy ? 'Syncing…' : `Sync ${plural(chosen.length, 'report')}`}
            </Button>
          )}
        </div>
      }
    >
      <div className="cloud-toolbar">
        {/* First, because it is what an empty dialog needs and what a full
            one is changed by: the reports below are this pod's, and this is
            where that set is decided. */}
        {onAddReports && (
          <Button variant="primary" size="sm" onClick={onAddReports}>
            + Add reports
          </Button>
        )}
        {/* Nothing to narrow on a pod with no reports, and a row of
            zeroes over an empty note says nothing worth the space. The
            button stays: it is what to do about the empty note. */}
        {reports.length > 0 && <ReportFilters reports={reports} filter={filter} />}
      </div>

      {shown.length === 0 ? (
        <EmptyNote
          action={
            reports.length === 0 &&
            onAddReports && (
              <Button variant="primary" onClick={onAddReports}>
                + Add reports
              </Button>
            )
          }
        >
          {reports.length > 0
            ? 'No report matches. Widen the module, the type or what is typed.'
            : onAddReports
              ? 'No reports on this pod yet. Add the ones this environment loads from the Report Library.'
              : 'No reports on this pod yet. Ask an administrator to add the ones it loads.'}
        </EmptyNote>
      ) : (
        <TableWrap label={`Reports on ${podName}`}>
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
                <th>Module</th>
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
                const label = CATEGORY_TABS.find((t) => t.id === report.category)?.label ?? report.category;
                return (
                  <tr key={report.id} className={cx(on && 'is-picked')}>
                    <td className="pick-cell">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => toggle(report.id)}
                        aria-label={`Sync ${report.name}`}
                      />
                    </td>
                    <td className="rl-report">
                      <div className="rl-name">{report.name}</div>
                      <div className="rl-path mono">{report.catalogPath}</div>
                    </td>
                    <td>{report.moduleName || <span className="dim">Global</span>}</td>
                    <td>
                      <span className={cx('rl-type', `is-${report.category}`)}>{label}</span>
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
                          {/* Off this pod, with what it loaded. The report
                           * itself is untouched: Add reports puts it back. */}
                          {onRemove && (
                            <Button
                              size="sm"
                              variant="danger"
                              onClick={() => setGoing([report])}
                              title={`Take ${report.name} off ${podName}`}
                            >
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

      {going && (
        <ConfirmModal
          open
          onOpenChange={(open) => !open && setGoing(null)}
          title={goingOne ? 'Delete report' : `Delete ${going.length} reports`}
          confirmLabel={goingOne ? 'Delete it' : 'Delete them'}
          danger
          // It throws on failure, so the dialog stays open and says why.
          onConfirm={() => remove(going)}
        >
          Take <b>{goingOne ? goingOne.name : plural(going.length, 'report')}</b> off <b>{podName}</b>
          {goingRows > 0 ? (
            <>
              {' '}
              and throw away the {plural(goingRows, 'row')} it holds in{' '}
              <b>{goingOne ? goingOne.tableName : plural(going.length, 'table')}</b>?
            </>
          ) : (
            '? Nothing is loaded from it yet, so there is no data to lose.'
          )}{' '}
          {goingOne ? 'It stays' : 'They stay'} in the Report Library and other pods keep theirs. Add{' '}
          {goingOne ? 'it' : 'them'} back from Add reports, and sync to fill the {goingOne ? 'table' : 'tables'} again.
        </ConfirmModal>
      )}
    </Modal>
  );
}
