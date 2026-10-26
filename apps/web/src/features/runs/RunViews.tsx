/* Runs, as a table and in detail. Shared by the Validate step, Run history
 * and the Overview.
 *
 * A run's detail is one row per kind of validation, not one per check. A
 * built-in check runs once per column it is about - Required Values alone is
 * a check per mandatory attribute - so the old list repeated the same name
 * twenty times and left the reader to add the findings up. Each kind is now a
 * row carrying every column of the tally: what it is, how it came out, how
 * many checks it was, what they flagged and what that keeps out of the .dat.
 *
 * Opening a row lists the checks inside it, and a failed one opens onto the
 * flagged records (up to the row cap) with the reason its rule gives for each
 * one. A warning is a finding that does not stop the load, so a run can pass
 * with warnings against it. */

import { Button, EmptyNote, Modal, StatePill, TableWrap, UserChip } from '@charlie/ui';
import { useState } from 'react';

import { downloadUrl } from '../../api/journey';
import { useRunDetail, type Check, type CheckStatus, type Run, type RunSummary } from '../../api/runs';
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
          {plural(check.excluded, 'record')} left out of the .dat: this rule rejects what it flags, so the component
          loads without them.
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ categories */
/** How bad a status is. A kind of validation is reported as the worst of the
 *  checks inside it: one failed column fails the kind. */
const RANK: Record<CheckStatus, number> = { Error: 4, Failed: 3, Warning: 2, Skipped: 1, Passed: 0 };

interface Category {
  name: string;
  status: CheckStatus;
  checks: Check[];
  findings: number;
  excluded: number;
}

/** The run's checks as the kinds of validation they report under, worst
 *  first: what needs reading comes before what passed. */
function categorise(results: Check[]): Category[] {
  const byName = new Map<string, Check[]>();
  for (const check of results) {
    const found = byName.get(check.name);
    if (found) found.push(check);
    else byName.set(check.name, [check]);
  }
  return [...byName]
    .map(([name, checks]) => ({
      name,
      checks,
      status: checks.reduce<CheckStatus>((worst, c) => (RANK[c.status] > RANK[worst] ? c.status : worst), 'Passed'),
      findings: checks.reduce((n, c) => n + c.findings, 0),
      excluded: checks.reduce((n, c) => n + c.excluded, 0),
    }))
    .sort((a, b) => RANK[b.status] - RANK[a.status] || a.name.localeCompare(b.name));
}

function CategoryRow({ category }: { category: Category }) {
  const [open, setOpen] = useState(false);
  const label = `${open ? 'Hide' : 'Show'} the checks in ${category.name}`;
  return (
    <>
      <tr>
        <td>{category.name}</td>
        <td>
          <StatePill label={category.status} />
        </td>
        <td className="num">{category.checks.length}</td>
        <td className="num">{category.findings || <span className="dim">—</span>}</td>
        <td className="num">{category.excluded || <span className="dim">—</span>}</td>
        <td className="right">
          <Button size="sm" aria-expanded={open} aria-label={label} onClick={() => setOpen(!open)}>
            {open ? 'Hide checks' : 'Checks'}
          </Button>
        </td>
      </tr>
      {open && (
        <tr className="run-category-open">
          <td colSpan={6}>
            <div className="row-list run-checks">
              {category.checks.map((check, i) => (
                <CheckRow key={i} check={check} />
              ))}
            </div>
          </td>
        </tr>
      )}
    </>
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
  // reported and do not stop the load, and an error rejects its records and
  // lets the rest go. So saying "nothing flagged" would be wrong, and so
  // would a plain green tick over several hundred rejected records.
  const clean = passed && run.findings === 0;
  const kept = passed && run.excluded > 0;
  const verdict = !passed
    ? 'Needs attention'
    : kept
      ? 'Validated, with records left out'
      : run.kind === 'validate'
        ? 'Validation successful'
        : 'Rules passed';
  return (
    <>
      <div className={`verdict ${passed ? (run.warnings > 0 || kept ? 'warn' : 'ok') : 'err'}`} role="status">
        <b>{verdict}</b>
        {plural(run.records, 'record')} checked by {run.executedBy} {relTime(run.startedAt)}
        {clean ? ', nothing flagged.' : `: ${plural(run.findings, 'finding')}.`}
        {passed && run.warnings > 0 && ` ${plural(run.warnings, 'warning')}, which do not stop the load.`}
        {run.excluded > 0 && ` ${plural(run.excluded, 'record')} rejected and left out of the .dat; the rest load.`}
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
      {run.results.length ? (
        <TableWrap label={`What ${run.componentName} was validated for`}>
          <table className="table run-categories">
            <thead>
              <tr>
                <th>Validation</th>
                <th>Result</th>
                <th>Checks</th>
                <th>Records flagged</th>
                <th>Kept out of .dat</th>
                <th>
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {categorise(run.results).map((category) => (
                <CategoryRow key={category.name} category={category} />
              ))}
            </tbody>
          </table>
        </TableWrap>
      ) : (
        <EmptyNote>No approved, active rules ran for this component.</EmptyNote>
      )}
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
