/* Which of the library's reports a pod loads from.
 *
 * The Report Library is one list shared by every customer. A pod needs a
 * handful of it - the lookups and mandatory-fields reports that environment
 * actually has - and offering the whole library every time somebody loads
 * reference data made the choice again on every load, from a list that grows
 * with every customer.
 *
 * So the set is picked once, here, and the pod's own dialog (`ReportPicker`)
 * shows that and nothing else. This is the only place the whole library is
 * on screen for a pod, which is why it is a separate dialog rather than a
 * mode of the other one: choosing what a pod is for and loading what it
 * holds are different jobs, done at different times, by different people.
 */

import { Button, cx, EmptyNote, Modal, TableWrap } from '@charlie/ui';
import { useMemo, useState } from 'react';

import { type Report, type ReportCategory } from '../../api/reports';
import { plural } from '../../lib/format';
import { CATEGORY_TABS } from './report';

export function ReportChooser({
  podName,
  reports,
  chosen,
  saving,
  onSave,
  onClose,
}: {
  podName: string;
  /** Every report in the library: this is the one place they all show. */
  reports: Report[];
  /** The ids the pod has now, which is what the boxes start as. */
  chosen: number[];
  saving: boolean;
  /** The whole set, replacing what the pod had. */
  onSave: (reportIds: number[]) => Promise<unknown>;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<ReadonlySet<number>>(() => new Set(chosen));
  const [filter, setFilter] = useState('');
  const [tab, setTab] = useState<ReportCategory | 'all'>('all');

  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return reports.filter(
      (r) =>
        (tab === 'all' || r.category === tab) &&
        (!needle || `${r.name} ${r.catalogPath} ${r.tableName} ${r.moduleName}`.toLowerCase().includes(needle)),
    );
  }, [reports, tab, filter]);

  /* Every box on screen, ticked or cleared together. Unlike the loading
     dialog's, this one counts the whole library rather than what is shown:
     the ticks are the pod's set, and narrowing the filter does not untick
     what it hides. */
  const allShown = shown.length > 0 && shown.every((r) => picked.has(r.id));
  const toggleAll = () =>
    setPicked((was) => {
      const next = new Set(was);
      for (const r of shown)
        if (allShown) next.delete(r.id);
        else next.add(r.id);
      return next;
    });

  const toggle = (id: number) =>
    setPicked((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  // What the save would change, so the button can say it rather than the
  // person counting the boxes themselves.
  const added = [...picked].filter((id) => !chosen.includes(id)).length;
  const removed = chosen.filter((id) => !picked.has(id)).length;
  const dirty = added > 0 || removed > 0;

  return (
    <Modal
      open
      size="large"
      onOpenChange={(open) => !open && onClose()}
      title={`Add reports — ${podName}`}
      footLeft={
        <span className="field-hint">
          {dirty
            ? [added && `${plural(added, 'report')} added`, removed && `${plural(removed, 'report')} removed`]
                .filter(Boolean)
                .join(' · ')
            : `${plural(picked.size, 'report')} on this pod.`}
        </span>
      }
      foot={
        <div className="rp-foot">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={saving || !dirty} onClick={() => void onSave([...picked]).then(onClose)}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </div>
      }
    >
      <div className="cloud-toolbar">
        <input
          aria-label="Filter the reports"
          placeholder="Filter by name, path, table or module…"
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
            ? 'No reports in the Report Library yet. Add one there first.'
            : 'No report matches. Clear the filter to see the rest.'}
        </EmptyNote>
      ) : (
        <TableWrap label={`Reports that could be added to ${podName}`}>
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
              </tr>
            </thead>
            <tbody>
              {shown.map((report) => {
                const on = picked.has(report.id);
                const one = CATEGORY_TABS.find((t) => t.id === report.category)?.one ?? report.category;
                return (
                  <tr key={report.id} className={cx(on && 'is-picked')}>
                    <td className="pick-cell">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => toggle(report.id)}
                        aria-label={`Add ${report.name} to ${podName}`}
                      />
                    </td>
                    <td className="rl-report">
                      <div className="rl-name">{report.name}</div>
                      <div className="rl-path mono">{report.catalogPath}</div>
                    </td>
                    <td>{report.moduleName || <span className="dim rl-no-module">No module</span>}</td>
                    <td>
                      <span className={cx('rl-type', `is-${report.category}`)}>{one}</span>
                    </td>
                    <td className="mono dim">{report.tableName}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
    </Modal>
  );
}
