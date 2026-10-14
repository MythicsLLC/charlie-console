/* Runs, as a table and in detail. Shared by the Validate step, Run history
 * and the Overview. A run's detail lists every check with what it found;
 * a failed check opens to the flagged records (up to the row cap), with the
 * reason its rule gives for each one. A warning is a finding that does not
 * stop the load, so a run can pass with warnings against it. */

import { Button, EmptyNote, Modal, StatePill, TableWrap, UserChip } from '@charlie/ui';
import { useState } from 'react';

import { downloadUrl } from '../../api/journey';
import { useRunDetail, type Check, type Run, type RunSummary } from '../../api/runs';
import { plural, relTime } from '../../lib/format';

const KIND = { validate: 'Validate', rules: 'Run rules' } as const;

export function RunResult({ run }: { run: RunSummary }) {
  return (
    <>
      <StatePill label={run.status} />
      {run.findings > 0 && <span className="dim"> {plural(run.findings, 'finding')}</span>}
    </>
  );
}

export function RunsTable({
  runs,
  label,
  onOpen,
  showWorkspace = true,
  showComponent = true,
  showBy = true,
  empty,
}: {
  runs: RunSummary[];
  label: string;
  onOpen: (run: RunSummary) => void;
  showWorkspace?: boolean;
  showComponent?: boolean;
  showBy?: boolean;
  empty: string;
}) {
  const columns = 5 + Number(showWorkspace) + Number(showComponent) + Number(showBy);
  return (
    <TableWrap label={label}>
      <table className="table">
        <thead>
          <tr>
            <th>Run</th>
            {showWorkspace && <th>Workspace</th>}
            {showComponent && <th>Component</th>}
            <th>Type</th>
            <th>Result</th>
            {showBy && <th>By</th>}
            <th>When</th>
            <th>
              <span className="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {runs.length ? (
            runs.map((run) => (
              <tr key={run.id}>
                <td className="num">#{run.id}</td>
                {showWorkspace && <td>{run.workspaceName}</td>}
                {showComponent && <td>{run.componentName}</td>}
                <td className="dim">{KIND[run.kind]}</td>
                <td>
                  <RunResult run={run} />
                </td>
                {showBy && (
                  <td>
                    <UserChip name={run.executedBy} />
                  </td>
                )}
                <td className="dim">{relTime(run.startedAt)}</td>
                <td className="right">
                  <Button size="sm" onClick={() => onOpen(run)} aria-label={`Detail of run #${run.id}`}>
                    Detail
                  </Button>
                </td>
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={columns} className="empty-note">
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </TableWrap>
  );
}

function Findings({ check }: { check: Check }) {
  const shown = check.sample.length;
  // The rule's reason, rendered for this record. Only when the rule carries
  // one, so a check without one keeps the columns it returned and nothing else.
  const reasons = check.reasons.length > 0;
  return (
    <div className="run-findings">
      <TableWrap label={`Records flagged by ${check.name}`}>
        <table className="table">
          <thead>
            <tr>
              {check.columns.map((c) => (
                <th key={c} className="mono">
                  {c}
                </th>
              ))}
              {reasons && <th>Reason</th>}
            </tr>
          </thead>
          <tbody>
            {check.sample.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => (
                  <td key={j} className="mono">
                    {cell || <span className="dim">(blank)</span>}
                  </td>
                ))}
                {reasons && <td>{check.reasons[i]}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {check.findings > shown && (
        <p className="field-hint">
          Showing the first {shown} of {check.findings}.
        </p>
      )}
      {check.excluded > 0 && (
        <p className="field-hint">
          {plural(check.excluded, 'record')} left out of the .dat: this rule says they must not load.
        </p>
      )}
    </div>
  );
}

function CheckRow({ check }: { check: Check }) {
  const [open, setOpen] = useState<'records' | 'sql' | null>(null);
  const toggle = (what: 'records' | 'sql') => setOpen(open === what ? null : what);
  return (
    <div className="row-item run-check">
      <div className="row-main">
        <div>
          <div className="row-title">
            <StatePill label={check.status} />
            {check.name}
          </div>
          <div className="row-meta">{check.message}</div>
        </div>
      </div>
      <div className="row-actions">
        {check.sample.length > 0 && (
          <Button size="sm" aria-expanded={open === 'records'} onClick={() => toggle('records')}>
            {open === 'records' ? 'Hide records' : `Show ${plural(check.findings, 'record')}`}
          </Button>
        )}
        {check.sql && (
          <Button size="sm" aria-expanded={open === 'sql'} onClick={() => toggle('sql')}>
            SQL
          </Button>
        )}
      </div>
      {open === 'records' && <Findings check={check} />}
      {open === 'sql' && <div className="code-block run-sql">{check.sql}</div>}
    </div>
  );
}

export function RunDetail({ run }: { run: Run }) {
  const passed = run.status === 'Passed';
  const skipped = run.results.filter((c) => c.status === 'Skipped').length;
  // A run that passed can still have findings against it: warnings are
  // reported and do not stop the load, so saying "nothing flagged" would
  // be wrong.
  const clean = passed && run.findings === 0;
  return (
    <>
      <div className={`verdict ${passed ? (run.warnings > 0 ? 'warn' : 'ok') : 'err'}`} role="status">
        <b>{passed ? (run.kind === 'validate' ? 'Validation successful' : 'Rules passed') : 'Needs attention'}</b>
        {plural(run.records, 'record')} checked by {run.executedBy} {relTime(run.startedAt)}
        {clean ? ', nothing flagged.' : `: ${plural(run.findings, 'finding')}.`}
        {passed && run.warnings > 0 && ` ${plural(run.warnings, 'warning')}, which do not stop the load.`}
        {run.excluded > 0 && ` ${plural(run.excluded, 'record')} left out of the .dat.`}
        {skipped > 0 && ` ${plural(skipped, 'check')} skipped.`}
      </div>
      {/* Reading the findings is where someone decides to send them back, so
          the file is offered here and not only on the step. The workbook is
          built from the component's last validation, which is this run only
          while it is the latest one. */}
      {run.kind === 'validate' && run.findings > 0 && (
        <p className="hdl-action-row">
          <a className="btn" href={downloadUrl(run.workspaceId, `/components/${run.componentId}/failures`)}>
            ↓ Failed records (.xlsx)
          </a>
          <span className="field-hint">
            Every flagged record of {run.componentName}, with the error and warning reasons beside it.
          </span>
        </p>
      )}
      <div className="row-list run-checks">
        {run.results.length ? (
          run.results.map((check, i) => <CheckRow key={i} check={check} />)
        ) : (
          <EmptyNote>No approved, active rules ran for this component.</EmptyNote>
        )}
      </div>
    </>
  );
}

/** A run in a dialog: pass the run itself, or its id to fetch it. */
export function RunModal({ run, runId, onClose }: { run?: Run; runId?: number; onClose: () => void }) {
  const fetched = useRunDetail(run ? null : (runId ?? null));
  const shown = run ?? fetched.data;
  const title = shown
    ? `${shown.kind === 'validate' ? 'Validation results' : 'Rule run'} #${shown.id} · ${shown.componentName}`
    : `Run #${runId}`;
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={title}
      size="large"
      foot={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {shown ? (
        <RunDetail run={shown} />
      ) : (
        <EmptyNote>{fetched.error ? fetched.error.message : 'Loading the run…'}</EmptyNote>
      )}
    </Modal>
  );
}
