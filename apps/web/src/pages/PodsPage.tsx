/* Pods: one per customer environment. Administrators register, edit and
 * delete them, store the service account's password (write-only, encrypted on
 * the server) and Test them against Oracle; analysts see the pods they may
 * load reference data from.
 *
 * Lookups and mandatory fields are loaded as one batch, so the tables a pod
 * holds are one set taken at one moment. Each report takes ten to fifteen
 * minutes and runs in the worker, so the page watches the batch rather than
 * waiting on a request (ADR 0008). */

import { Badge, Button, ConfirmModal, cx, EmptyNote, Modal, PageHeader, StatePill } from '@charlie/ui';
import { useState, type FormEvent } from 'react';

import { useSignedIn } from '../api/auth';
import {
  useClearPodSecret,
  useCreatePod,
  useDeletePod,
  usePods,
  useSetPodSecret,
  useTestPod,
  useUpdatePod,
  type Pod,
  type PodEnv,
  type PodInput,
} from '../api/core';
import { duration, plural, relTime } from '../lib/format';
import { spanSeconds, useElapsed } from '../lib/useElapsed';
import {
  useLatestLoad,
  useLoad,
  useLoadActions,
  usePodReference,
  useReports,
  type ItemStatus,
  type Load,
} from '../api/reports';
import { PageState } from '../lib/Loading';
import { SaveLine } from '../lib/SaveLine';
import { useAutosave } from '../lib/useAutosave';
import { batchKey, beginWork } from '../lib/liveWork';
import { quietly, useRun } from '../lib/useRun';
import { ReportPicker } from '../features/reports/ReportPicker';
import { usePageShortcuts } from '../lib/shortcuts';
import { FIND, isFound, scrollToFound, useFound } from '../lib/useFound';

const ENVIRONMENTS: PodEnv[] = ['Production', 'UAT', 'Development', 'Test'];
const PHASE_2 = 'Transformation files arrive with Customer Data uploads (Phase 2)';

function PodForm({ pod, onClose }: { pod?: Pod; onClose: () => void }) {
  const create = useCreatePod();
  const update = useUpdatePod();
  const setSecret = useSetPodSecret();
  const clearSecret = useClearPodSecret();
  const run = useRun();
  // Write-only: empty means "keep what is stored". Never pre-filled.
  const [password, setPassword] = useState('');
  const [stored, setStored] = useState(pod?.secretSet ? { by: pod.secretSetBy, at: pod.secretSetAt } : null);
  const [form, setForm] = useState<PodInput & { name: string }>({
    name: pod?.name ?? '',
    customer: pod?.customer ?? '',
    env: pod?.env ?? 'UAT',
    baseUrl: pod?.baseUrl ?? '',
    serviceAccount: pod?.serviceAccount ?? '',
  });
  const set = (field: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [field]: e.target.value });
  const busy = create.isPending || update.isPending || setSecret.isPending || clearSecret.isPending;

  /* A pod that exists writes what it is as it is typed. Not its password:
     storing a secret is an act, and half a password is not one - so the box
     keeps its button and sends nothing until it is pressed. The pod code is
     not edited at all once a pod exists (it names the thing). */
  const auto = useAutosave({
    initial: form,
    can: (values: typeof form) => (values.customer.trim() ? '' : 'a pod needs a customer'),
    save: ({ name: _name, ...rest }: typeof form) => update.mutateAsync({ id: pod?.id ?? 0, ...rest }),
  });
  const autosaves = !!pod;
  const keep = (next: Partial<typeof form> = {}) => {
    if (autosaves) auto.flush({ ...form, ...next });
  };
  const passwordWaiting = !!password.trim();

  function close() {
    keep();
    onClose();
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const { name, ...rest } = form;
    quietly(
      run(
        async () => {
          const saved = pod
            ? await update.mutateAsync({ id: pod.id, ...rest })
            : await create.mutateAsync({ name, ...rest });
          return password ? setSecret.mutateAsync({ id: saved.id, password }) : saved;
        },
        pod ? `Password stored for ${pod.name}` : `Added ${name.trim().toUpperCase()}`,
      ).then(pod ? () => setPassword('') : onClose),
    );
  }

  function clearStored() {
    if (!pod) return;
    quietly(
      run(() => clearSecret.mutateAsync(pod.id), `Cleared the password for ${pod.name}`).then(() => setStored(null)),
    );
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      title={pod ? `Edit ${pod.name}` : 'Add pod'}
      footLeft={autosaves ? <SaveLine state={auto.state} idle="Saves as you leave each field" /> : undefined}
      foot={
        <>
          <Button onClick={close}>{pod ? 'Close' : 'Cancel'}</Button>
          {(!pod || passwordWaiting) && (
            <Button variant="primary" onClick={() => submit()} disabled={busy}>
              {pod ? 'Store the password' : 'Add pod'}
            </Button>
          )}
        </>
      }
    >
      <form className="form-grid" onSubmit={submit}>
        <div className="form-field">
          <label htmlFor="pod_name">Pod code</label>
          <input
            id="pod_name"
            value={form.name}
            onChange={set('name')}
            placeholder="ACME-UAT"
            disabled={!!pod}
            autoFocus
          />
        </div>
        <div className="form-field">
          <label htmlFor="pod_env">Environment</label>
          <select
            id="pod_env"
            value={form.env}
            onChange={(e) => {
              set('env')(e);
              keep({ env: e.target.value as typeof form.env });
            }}
          >
            {ENVIRONMENTS.map((env) => (
              <option key={env}>{env}</option>
            ))}
          </select>
        </div>
        <div className="form-field full">
          <label htmlFor="pod_customer">Customer</label>
          <input
            id="pod_customer"
            value={form.customer}
            onChange={set('customer')}
            onBlur={() => keep()}
            placeholder="ACME Corporation"
          />
        </div>
        <div className="form-field full">
          <label htmlFor="pod_url">HCM endpoint</label>
          <input
            id="pod_url"
            value={form.baseUrl}
            onChange={set('baseUrl')}
            onBlur={() => keep()}
            placeholder="https://acme-uat.fa.oraclecloud.com"
          />
        </div>
        <div className="form-field full">
          <label htmlFor="pod_user">Service account</label>
          <input
            id="pod_user"
            value={form.serviceAccount}
            onChange={set('serviceAccount')}
            onBlur={() => keep()}
            placeholder="SVC_HDL_UAT"
          />
        </div>
        <div className="form-field full">
          <label htmlFor="pod_pass">Password</label>
          <input
            id="pod_pass"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={stored ? 'Leave empty to keep the stored password' : "The service account's password"}
            maxLength={200}
          />
          <span className="field-hint secret-state">
            {stored ? (
              <>
                Stored · set by {stored.by} {relTime(stored.at)}
                <Button size="sm" variant="ghost" onClick={clearStored} disabled={busy}>
                  Clear stored password
                </Button>
              </>
            ) : (
              'No password stored'
            )}
          </span>
          <span className="field-hint">Stored encrypted on this server. Never shown again.</span>
        </div>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

function testBlocked(pod: Pod): string | undefined {
  if (!pod.baseUrl) return 'Add the HCM endpoint first';
  if (!pod.serviceAccount || !pod.secretSet) return 'Set the service account and its password first';
  return undefined;
}

const PHASE: Record<ItemStatus, string> = {
  Queued: 'Waiting its turn',
  Running: 'Running on the pod',
  Succeeded: 'Loaded',
  Failed: 'Failed',
  Cancelled: 'Cancelled',
};

/* Hand the batch to the island (`app/island.ts`).
 *
 * This is the longest thing the console starts: ten to fifteen minutes per
 * report, several reports to a batch, and a panel that says so in as many
 * words - "you can leave this page". Somebody who does should not have to
 * take the console's word for it and come back to check, so the island
 * follows the batch from the shell and says how it went wherever they are.
 *
 * Keyed by the batch rather than by the pod: a retry carries on the same
 * batch, so it replaces what is being followed instead of adding to it. */
function follow(pod: Pod, load: Load): void {
  beginWork({
    key: batchKey(load.id),
    // The panel's own words for it, so the island and the page it came from
    // say the same thing. One report asked for on its own is named instead:
    // "Loading reference data" for a single lookup table is a grander claim
    // than the tile that started it makes.
    title: load.total === 1 ? `Loading ${load.items[0]?.reportName ?? 'a report'}` : 'Loading reference data',
    detail: pod.name,
    where: `/pods?${FIND}=${encodeURIComponent(pod.name)}`,
    follow: { kind: 'load', id: load.id, podId: pod.id },
    startedAt: new Date(load.startedAt).getTime() || Date.now(),
  });
}

/** The batch panel: one progress bar for the whole load, so lookups and
 * mandatory fields read as one thing being fetched rather than several. */
function LoadPanel({ pod, load }: { pod: Pod; load: Load }) {
  const actions = useLoadActions(pod.id);
  const run = useRun();
  const running = !load.finished;
  const elapsed = useElapsed(load.startedAt, running);
  const held = spanSeconds(load.startedAt, load.finishedAt) ?? elapsed;
  const failed = load.status === 'Failed';
  // Some arrived and some did not: kept rows are still usable, so this is
  // warned about rather than shown as a failure.
  const partial = load.status === 'Completed with errors';
  const current = load.items.find((i) => i.status === 'Running');
  const retryable = load.items.some((i) => i.status === 'Failed' || i.status === 'Cancelled');
  // With one report there is nothing to count, so the bar runs indeterminate.
  const single = load.total <= 1;
  const percent = load.total ? Math.round((load.done / load.total) * 100) : 0;

  return (
    <div
      className={[
        'ref-batch',
        running ? 'is-running' : '',
        single ? 'is-single' : '',
        failed ? 'is-failed' : '',
        partial ? 'is-partial' : '',
        load.status === 'Succeeded' ? 'is-done' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="ref-batch-head">
        {running && <span className="ref-dot" aria-hidden="true" />}
        <span className="ref-batch-title">
          {running ? 'Loading reference data' : `Reference data ${load.status.toLowerCase()}`}
        </span>
        <span className="ref-batch-count">
          {load.done} of {plural(load.total, 'report')} · {duration(held)}
        </span>
      </div>
      <div
        className="ref-batch-bar"
        role="progressbar"
        aria-valuenow={single ? undefined : load.done}
        aria-valuemin={0}
        aria-valuemax={load.total}
        aria-label={`${load.done} of ${load.total} reports loaded`}
      >
        <div className="ref-batch-fill" style={{ width: `${single && running ? 100 : percent}%` }} />
      </div>
      <div className="ref-batch-note">
        {load.error ||
          (current
            ? `Running ${current.reportName}. A report can take ten to fifteen minutes; you can leave this page.`
            : running
              ? 'Queued. The worker will pick this up in a moment.'
              : `${plural(load.rows, 'row')} loaded by ${load.startedBy}.`)}
      </div>
      {(running || retryable) && (
        <div className="ref-batch-actions">
          {retryable && (
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                quietly(
                  run(
                    async () => {
                      const next = await actions.retry.mutateAsync(load.id);
                      follow(pod, next);
                      return next;
                    },
                    () => 'Retrying the reports that failed',
                  ),
                )
              }
            >
              Retry the failed
            </Button>
          )}
          {running && (
            <Button
              size="sm"
              onClick={() =>
                quietly(
                  run(
                    () => actions.cancel.mutateAsync(load.id),
                    () => 'Stopped. A report already running will finish.',
                  ),
                )
              }
            >
              Stop
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** What this pod holds, and the one place the reports to load are chosen.
 *
 * A tile per report was the whole of this, and it only worked while a
 * customer had one report of each kind. Several lookup reports is ordinary -
 * two consultants, two reports, a table each - and a tile each turned the
 * choice into a row of buttons, where pressing two of them made two batches.
 * Reports in one batch share a `batchAt`, which is what lets the tables they
 * fill claim to be in step with one another, so two batches is the one
 * outcome worth making hard to reach.
 *
 * So: the pod says what it holds, and the choosing happens in a dialog over
 * the library (`ReportPicker`), where several reports go into one batch and
 * the library can be corrected without leaving the page. */
function ReferencePanel({ pod, admin }: { pod: Pod; admin: boolean }) {
  const reports = useReports();
  const loaded = usePodReference(pod.id);
  const latest = useLatestLoad(pod.id);
  const [watching, setWatching] = useState<number | null>(null);
  const [choosing, setChoosing] = useState(false);
  // Whichever batch is in hand: one just started here, or the one already
  // running when the page was opened.
  const id = watching ?? latest.data?.id ?? null;
  const live = useLoad(pod.id, id);
  const load = live.data ?? latest.data ?? null;
  const actions = useLoadActions(pod.id);
  const run = useRun();
  const ready = pod.serviceAccount && pod.secretSet && pod.status === 'Connected';
  const reason = !pod.canLoad
    ? "You haven't been allowed to load from this pod"
    : ready
      ? undefined
      : 'Set the service account and password, and Test, first';
  const busy = Boolean(load && !load.finished);
  const fillers = reports.data;
  const started = (promise: Promise<Load>) =>
    run<Load>(
      async () => {
        const next = await promise;
        setWatching(next.id);
        follow(pod, next);
        return next;
      },
      (next) => `Loading ${plural(next.total, 'report')} from ${pod.name}`,
    );

  // The batch's stamp, so tables fetched together can say they are in step.
  const together = load?.status === 'Succeeded' ? load.id : null;
  const held = loaded.data ?? [];
  const inStep = held.filter((r) => together !== null && r.loadId === together).length;
  const rows = held.reduce((sum, r) => sum + r.rows, 0);
  const newest = held.reduce<string>((at, r) => (!at || r.loadedAt > at ? r.loadedAt : at), '');
  // Lookup reports are what a lookup rule reads, through the one table a run
  // assembles from all of them, so the pod says how many it has rather than
  // leaving it to be counted.
  const lookups = (fillers ?? []).filter((r) => r.category === 'lookup');
  const lookupsHeld = lookups.filter((r) => held.some((h) => h.table === r.tableName)).length;

  return (
    <>
      <div className="ref-overview">
        <div className="ref-head">
          <span className="ref-label">Reference data</span>
        </div>
        {!fillers?.length ? (
          <div className="ref-meta">No reports in the Report Library yet</div>
        ) : (
          <>
            <div className="ref-meta">
              {held.length
                ? `${held.length} of ${plural(fillers.length, 'table')} loaded · ${plural(rows, 'row')} · newest ${relTime(newest)}`
                : `Nothing loaded yet · ${plural(fillers.length, 'report')} in the library`}
            </div>
            <div className="ref-meta dim">
              {lookups.length
                ? `${lookupsHeld} of ${plural(lookups.length, 'lookup report')} loaded — a lookup rule reads them as one table`
                : 'No lookup reports in the library yet'}
            </div>
            {inStep > 1 && <span className="ref-insync">{plural(inStep, 'table')} in step with one load</span>}
          </>
        )}
        <div className="ref-overview-actions">
          <Button
            size="sm"
            variant="primary"
            blockedReason={reason}
            disabled={busy || !fillers?.length}
            onClick={() => setChoosing(true)}
          >
            {busy ? 'Loading…' : 'Choose reports…'}
          </Button>
          {Boolean(fillers?.length) && (
            <Button
              size="sm"
              blockedReason={reason}
              disabled={busy}
              onClick={() => quietly(started(actions.start.mutateAsync(undefined)))}
            >
              Load lookups and mandatory fields
            </Button>
          )}
        </div>
      </div>
      {load && (
        <div className="ref-progress">
          <LoadPanel pod={pod} load={load} />
        </div>
      )}
      {/* What the pod holds, report by report: compact, because this is a
          record of what happened rather than a row of buttons. During a
          batch each report says where it has got to. */}
      {Boolean(fillers?.length) && (
        <div className="ref-list">
          <div className="ref-head">
            <span className="ref-label">Tables</span>
          </div>
          <div className="table-wrap ref-table">
            <table className="table">
              <thead>
                <tr>
                  <th>Report</th>
                  <th>Table</th>
                  <th className="right">Rows</th>
                  <th>State</th>
                </tr>
              </thead>
              <tbody>
                {fillers!.map((report) => {
                  const have = held.find((r) => r.table === report.tableName);
                  const item = load?.items.find((i) => i.reportId === report.id);
                  const state = busy ? item?.status : undefined;
                  return (
                    <tr
                      key={report.id}
                      className={cx(
                        state === 'Running' && 'is-running',
                        state === 'Queued' && 'is-waiting',
                        item?.status === 'Failed' && 'is-failed',
                        !busy && together !== null && have?.loadId === together && 'is-fresh',
                      )}
                    >
                      <td>{report.name}</td>
                      <td className="mono dim">{report.tableName}</td>
                      <td className="right mono">{have ? have.rows.toLocaleString() : '—'}</td>
                      <td>
                        {item && (state || item.status === 'Failed') ? (
                          <span className={cx('ref-phase', item.status === 'Failed' && 'is-failed')}>
                            {state === 'Running' && <span className="ref-dot" aria-hidden="true" />}
                            {item.error && item.error !== load?.error ? item.error : PHASE[item.status]}
                          </span>
                        ) : have ? (
                          <span className="dim">{relTime(have.loadedAt)}</span>
                        ) : (
                          <span className="dim">Not loaded</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {choosing && (
        <ReportPicker
          podName={pod.name}
          reports={fillers ?? []}
          loaded={loaded.data}
          admin={admin}
          busy={busy}
          blockedReason={reason}
          onLoad={(ids) => started(actions.start.mutateAsync(ids))}
          onClose={() => setChoosing(false)}
        />
      )}
    </>
  );
}

function PodCard({
  pod,
  admin,
  onEdit,
  onDelete,
  found = false,
}: {
  pod: Pod;
  admin: boolean;
  onEdit: () => void;
  onDelete: () => void;
  /** The one the console's search was looking for: marked, and scrolled to. */
  found?: boolean;
}) {
  const test = useTestPod();
  const run = useRun();
  return (
    <article className={cx('pod-card', found && 'is-found')} ref={scrollToFound(found)}>
      <header className="pod-head">
        <div className="pod-id">
          <h2 className="pod-name">{pod.name}</h2>
          <Badge>{pod.env}</Badge>
          <span className="dim">{pod.customer}</span>
        </div>
        {admin && (
          <div className="pod-tools">
            <StatePill label={pod.status} />
            <Button
              size="sm"
              disabled={test.isPending}
              blockedReason={testBlocked(pod)}
              onClick={() =>
                quietly(
                  run(
                    () => test.mutateAsync(pod.id),
                    (p) => `${p.name}: ${p.checkDetail}`,
                    // A real handshake with the customer's Oracle HCM, over
                    // whatever network is between here and it. It is the one
                    // call on this page that can take a while, and an
                    // administrator testing four pods does not have to stay.
                    { key: `pod-test:${pod.id}`, title: `Testing ${pod.name}`, detail: 'Signing in to Oracle HCM' },
                  ),
                )
              }
            >
              {test.isPending ? 'Testing…' : 'Test'}
            </Button>
            <Button size="sm" onClick={onEdit}>
              Edit
            </Button>
            <Button size="sm" variant="danger" onClick={onDelete}>
              Delete
            </Button>
          </div>
        )}
      </header>
      {admin && (
        <div className="pod-meta">
          <span className="mono">{pod.baseUrl || 'no endpoint yet'}</span>
          {pod.serviceAccount && (
            <span>
              {pod.serviceAccount}
              {pod.secretSet ? '' : ' (no password)'}
            </span>
          )}
          <span>{plural(pod.workspaceCount, 'workspace')}</span>
          <span>
            {pod.checkedAt
              ? `Checked ${relTime(pod.checkedAt)}${pod.checkedBy ? ` by ${pod.checkedBy}` : ''}`
              : 'Never tested'}
          </span>
        </div>
      )}
      {admin && pod.checkDetail && (
        <div className="pod-check" role="status">
          {pod.checkDetail}
        </div>
      )}
      {!pod.serviceAccount && (
        <div className="pod-note">
          {admin
            ? 'No service account yet. Add one with Edit before anything can load from this pod.'
            : "This pod isn't ready to load from yet. An administrator needs to add a service account."}
        </div>
      )}
      <div className="ref-grid">
        <ReferencePanel pod={pod} admin={admin} />
        {admin && (
          <div className="ref-section">
            <div className="ref-head">
              <span className="ref-label">Transformation file</span>
            </div>
            <div className="ref-meta">No transformation file uploaded yet</div>
            <div className="ref-overview-actions">
              <Button size="sm" variant="primary" blockedReason={PHASE_2}>
                Upload transformation file
              </Button>
            </div>
          </div>
        )}
      </div>
    </article>
  );
}

export function PodsPage() {
  const me = useSignedIn();
  const admin = me.role === 'admin';
  const pods = usePods();
  const remove = useDeletePod();
  const run = useRun();
  const [editing, setEditing] = useState<Pod | 'new' | null>(null);
  // The pod the console's search was looking for, if it was opened that way.
  const [found] = useFound();
  // The page's own key: the one button in its header.
  usePageShortcuts(admin ? [{ key: 'n', label: 'Add pod', run: () => setEditing('new') }] : []);
  const [deleting, setDeleting] = useState<Pod | null>(null);

  if (!pods.data) return <PageState error={pods.error} />;
  const shown = admin ? pods.data : pods.data.filter((p) => p.canLoad);

  return (
    <div className="page">
      <PageHeader
        title="Pods"
        intro={
          admin
            ? 'Customer environments, and the reference data pulled from each.'
            : 'Load lookups and mandatory fields for your pods.'
        }
        actions={
          admin && (
            <Button variant="primary" onClick={() => setEditing('new')}>
              + Add pod
            </Button>
          )
        }
      />
      {shown.length ? (
        <div className="pod-list">
          {shown.map((pod) => (
            <PodCard
              key={pod.id}
              pod={pod}
              admin={admin}
              onEdit={() => setEditing(pod)}
              onDelete={() => setDeleting(pod)}
              found={isFound(found, pod.name)}
            />
          ))}
        </div>
      ) : (
        <EmptyNote
          action={
            admin && (
              <Button variant="primary" onClick={() => setEditing('new')}>
                + Add pod
              </Button>
            )
          }
        >
          {admin
            ? 'No pods yet. Add one to start loading lookups and mandatory fields.'
            : 'No pods are assigned to you yet. Ask an administrator to give you access to a pod.'}
        </EmptyNote>
      )}

      {editing && <PodForm pod={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <ConfirmModal
          open
          onOpenChange={(open) => !open && setDeleting(null)}
          title="Delete pod"
          confirmLabel="Delete pod"
          danger
          onConfirm={() => run(() => remove.mutateAsync(deleting.id), `Deleted ${deleting.name}`)}
        >
          Delete <b>{deleting.name}</b> ({deleting.customer})? Workspaces that use it must be moved or deleted first.
        </ConfirmModal>
      )}
    </div>
  );
}
