/* Pods: one per customer environment. Administrators register, edit and
 * delete them, store the service account's password (write-only, encrypted on
 * the server) and Test them against Oracle; analysts see the pods they may
 * load reference data from.
 *
 * One line a pod, the way the workspace list is: a console with a dozen pods
 * is read by scanning it, and everything that is only needed while changing
 * a pod lives in the dialog that changes it.
 *
 * Lookups and mandatory fields are loaded as one batch, so the tables a pod
 * holds are one set taken at one moment. Each report takes ten to fifteen
 * minutes and runs in the worker, so the page watches the batch rather than
 * waiting on a request (ADR 0008). */

import {
  Badge,
  Button,
  Checkbox,
  ConfirmModal,
  cx,
  EmptyNote,
  Modal,
  PageHeader,
  Panel,
  Pill,
  StatePill,
} from '@charlie/ui';
import { useState, type FormEvent } from 'react';

import { useSignedIn } from '../api/auth';
import {
  useCatalog,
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
import { useLatestLoad, useLoad, useLoadActions, usePodReference, useReports, type Load } from '../api/reports';
import { PageState } from '../lib/Loading';
import { SaveLine } from '../lib/SaveLine';
import { useAutosave } from '../lib/useAutosave';
import { batchKey, beginWork } from '../lib/liveWork';
import { quietly, useRun } from '../lib/useRun';
import { ReportChooser } from '../features/reports/ReportChooser';
import { ReportPicker } from '../features/reports/ReportPicker';
import { usePageShortcuts } from '../lib/shortcuts';
import { FIND, isFound, scrollToFound, useFound } from '../lib/useFound';

const ENVIRONMENTS: PodEnv[] = ['Production', 'UAT', 'Development', 'Test'];

function PodForm({ pod, onClose }: { pod?: Pod; onClose: () => void }) {
  const create = useCreatePod();
  const update = useUpdatePod();
  const setSecret = useSetPodSecret();
  const clearSecret = useClearPodSecret();
  // The HDL Library's modules, which is where a pod's come from.
  const modules = useCatalog();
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
    moduleIds: pod?.moduleIds ?? [],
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
      ).then(
        pod
          ? /* The line under the field is this form's own record of what is
               stored, so storing one has to move it: it said "No password
               stored" beside a password that had just been stored. */
            (saved) => {
              setPassword('');
              if (saved.secretSet) setStored({ by: saved.secretSetBy, at: saved.secretSetAt });
            }
          : onClose,
      ),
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
        <fieldset className="form-field full pod-modules">
          {/* A group, not a select: a Fusion instance runs several modules at
              once, and the one it was set up for is rarely the only one live
              on it. From the HDL Library, so a module renamed there is
              renamed on every pod that runs it. */}
          <legend>Modules live on this pod</legend>
          {modules.data?.length === 0 ? (
            <span className="field-hint">The HDL Library has no modules yet.</span>
          ) : (
            <div className="pod-module-picks">
              {(modules.data ?? []).map((m) => (
                <label className="pod-module-pick" key={m.id}>
                  <Checkbox
                    checked={form.moduleIds.includes(m.id)}
                    onChange={() => {
                      const next = form.moduleIds.includes(m.id)
                        ? form.moduleIds.filter((id) => id !== m.id)
                        : [...form.moduleIds, m.id];
                      setForm({ ...form, moduleIds: next });
                      keep({ moduleIds: next });
                    }}
                  />
                  <span>{m.name}</span>
                </label>
              ))}
            </div>
          )}
        </fieldset>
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

/** One pod, on one line.
 *
 * The card this replaced carried the endpoint, the service account, the
 * workspace count, when it was last checked, what that check said, a banner
 * when there was no service account, and three lines about reference data -
 * for every pod, repeated down a page that holds a dozen of them. None of it
 * is read on the way past: the endpoint and the account are in Edit, where
 * they are changed; what the last check said is in the toast Test raises and
 * in the pill it leaves behind; and what each report filled is in the
 * chooser, beside the report that fills it.
 *
 * What is left is what a list of pods is for: which pod this is, whose it
 * is, whether it answers, whether its reference data is there - and the four
 * things you came to do to it. A batch in flight still opens a panel under
 * the row, because that is the one thing here that changes while you watch.
 *
 * Every way of loading is in the dialog over the library (`ReportPicker`):
 * the picked set, the whole set, and one report on its own. Reports in one
 * batch share a `batchAt`, which is what lets the tables they fill claim to
 * be in step with one another, so a second way to start a batch from the row
 * is the one way to load the wrong thing by accident. */
function PodRow({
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
  const reports = useReports();
  const loaded = usePodReference(pod.id);
  const latest = useLatestLoad(pod.id);
  const actions = useLoadActions(pod.id);
  // Changing which reports the pod loads from is a change to the pod.
  const update = useUpdatePod();
  const run = useRun();
  const [watching, setWatching] = useState<number | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [adding, setAdding] = useState(false);
  // Whichever batch is in hand: one just started here, or the one already
  // running when the page was opened.
  const id = watching ?? latest.data?.id ?? null;
  const live = useLoad(pod.id, id);
  const load = live.data ?? latest.data ?? null;
  const busy = Boolean(load && !load.finished);

  /* The library, and this pod's share of it. A pod is given the reports it
     loads from, so the dialog offers those: the library itself is one list
     for every customer, and choosing from all of it on every load is the
     thing the pod's own set exists to stop. */
  const library = reports.data ?? [];
  const fillers = library.filter((r) => pod.reportIds.includes(r.id));
  const held = loaded.data ?? [];
  const newest = held.reduce<string>((at, r) => (!at || r.loadedAt > at ? r.loadedAt : at), '');
  const ready = pod.serviceAccount && pod.secretSet && pod.status === 'Connected';
  const reason = !pod.canLoad
    ? "You haven't been allowed to load from this pod"
    : ready
      ? undefined
      : 'Set the service account and password, and Test, first';

  /* One clause, not three lines: is the reference data there, and how old.
     How many rows, which tables, and which of them came from one batch are
     all in the chooser, where they are acted on. */
  const reference = !fillers.length
    ? 'no reports on this pod'
    : held.length
      ? `${held.length} of ${plural(fillers.length, 'table')} · ${relTime(newest)}`
      : 'no reference data';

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

  return (
    <div className={cx('row-item', found && 'is-found')} ref={scrollToFound(found)}>
      <div className="row-main">
        <div>
          <div className="row-title">
            <span className="pod-name">{pod.name}</span>
            <Badge>{pod.env}</Badge>
            {admin && <StatePill label={pod.status} />}
          </div>
          {/* The one missing thing that stops everything else is named: Test
              and Choose reports both say so in their tooltips, but a pod
              that can do nothing should say so without being hovered. */}
          <div className="row-meta">
            {[pod.customer, reference, pod.serviceAccount ? '' : 'no service account yet'].filter(Boolean).join(' · ')}
          </div>
          {/* What this environment runs. Nothing recorded is not the same as
              running nothing, so it says which it is. */}
          <div className="pod-modules-on">
            {pod.moduleNames.length ? (
              pod.moduleNames.map((name) => <Pill key={name}>{name}</Pill>)
            ) : (
              <span className="dim">No modules recorded</span>
            )}
          </div>
        </div>
      </div>
      <div className="row-actions">
        <Button
          size="sm"
          variant="primary"
          blockedReason={reason}
          disabled={busy || (!fillers.length && !admin)}
          onClick={() => setChoosing(true)}
        >
          {busy ? 'Syncing…' : 'Choose reports…'}
        </Button>
        {admin && (
          <>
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
          </>
        )}
      </div>
      {/* The one thing on this page that moves while you watch, so it gets
          its own line under the row rather than a number in the meta. */}
      {load && (!load.finished || load.status === 'Failed' || load.status === 'Completed with errors') && (
        <div className="pod-row-progress">
          <LoadPanel pod={pod} load={load} />
        </div>
      )}
      {choosing && (
        <ReportPicker
          podName={pod.name}
          reports={fillers}
          loaded={loaded.data}
          admin={admin}
          busy={busy}
          blockedReason={reason}
          onLoad={(ids) => started(actions.start.mutateAsync(ids))}
          onLoadAll={() => started(actions.start.mutateAsync(undefined))}
          onClear={(reportId) => actions.clear.mutateAsync(reportId)}
          onAddReports={admin ? () => setAdding(true) : undefined}
          onClose={() => setChoosing(false)}
        />
      )}
      {adding && (
        <ReportChooser
          podName={pod.name}
          reports={library}
          chosen={pod.reportIds}
          saving={update.isPending}
          onSave={(reportIds) =>
            run<Pod>(
              () => update.mutateAsync({ id: pod.id, reportIds }),
              (next) => `${next.name} now loads ${plural(next.reportIds.length, 'report')}`,
            )
          }
          onClose={() => setAdding(false)}
        />
      )}
    </div>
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
  const modules = useCatalog();
  /* The module to narrow by: null is every one of them, and 0 is the pods
     nobody has recorded a module for. A pod runs several at once, so this
     asks "which pods run this", not "which pods are this". */
  const [moduleId, setModuleId] = useState<number | null>(null);

  if (!pods.data) return <PageState error={pods.error} />;
  const mine = admin ? pods.data : pods.data.filter((p) => p.canLoad);
  const runs = (pod: Pod, id: number) => (id === 0 ? !pod.moduleIds.length : pod.moduleIds.includes(id));
  const shown = moduleId === null ? mine : mine.filter((p) => runs(p, moduleId));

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
      {/* Only when there is a choice to make: one pod, or a library with no
          modules in it, and the control would be furniture. */}
      {mine.length > 1 && !!modules.data?.length && (
        <div className="cloud-toolbar pod-filter">
          {/* The page's one filter, so it is named out loud rather than left
              to a placeholder: the Report Library's sits beside a search box
              that gives it context, and this has nothing beside it. */}
          <label htmlFor="pod_module_filter">Module</label>
          <select
            id="pod_module_filter"
            className="pod-module-filter"
            value={moduleId === null ? '' : String(moduleId)}
            onChange={(e) => setModuleId(e.target.value === '' ? null : Number(e.target.value))}
          >
            <option value="">Every module</option>
            {modules.data.map((m) => (
              <option key={m.id} value={String(m.id)}>
                {m.name} ({mine.filter((p) => runs(p, m.id)).length})
              </option>
            ))}
            {mine.some((p) => !p.moduleIds.length) && (
              <option value="0">No modules recorded ({mine.filter((p) => !p.moduleIds.length).length})</option>
            )}
          </select>
          {moduleId !== null && (
            <span className="pod-filter-count">
              {plural(shown.length, 'pod')} of {mine.length}
            </span>
          )}
        </div>
      )}
      {shown.length ? (
        <Panel>
          <div className="row-list">
            {shown.map((pod) => (
              <PodRow
                key={pod.id}
                pod={pod}
                admin={admin}
                onEdit={() => setEditing(pod)}
                onDelete={() => setDeleting(pod)}
                found={isFound(found, pod.name)}
              />
            ))}
          </div>
        </Panel>
      ) : (
        <EmptyNote
          action={
            admin &&
            !mine.length && (
              <Button variant="primary" onClick={() => setEditing('new')}>
                + Add pod
              </Button>
            )
          }
        >
          {mine.length
            ? 'No pod runs that module. Choose another, or every module.'
            : admin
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
