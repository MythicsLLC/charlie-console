/* Pods: one per customer environment. Administrators register, edit and
 * delete them, store the service account's password (write-only, encrypted on
 * the server) and Test them against Oracle; analysts see the pods they may
 * load reference data from. Loading lookups, mandatory fields and misc setup
 * arrives with BI Publisher (Phase 4.4); the tiles say so until then. */

import { Badge, Button, ConfirmModal, EmptyNote, Modal, PageHeader, StatePill } from '@charlie/ui';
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
import { plural, relTime } from '../lib/format';
import { useLoadReference, usePodReference, useReports } from '../api/reports';
import { MiscSetupDialog } from '../features/pods/MiscSetupDialog';
import { PageState } from '../lib/Loading';
import { quietly, useRun } from '../lib/useRun';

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
        pod ? `Saved ${pod.name}` : `Added ${name.trim().toUpperCase()}`,
      ).then(onClose),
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
      onOpenChange={(open) => !open && onClose()}
      title={pod ? `Edit ${pod.name}` : 'Add pod'}
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => submit()} disabled={busy}>
            {pod ? 'Save pod' : 'Add pod'}
          </Button>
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
          <select id="pod_env" value={form.env} onChange={set('env')}>
            {ENVIRONMENTS.map((env) => (
              <option key={env}>{env}</option>
            ))}
          </select>
        </div>
        <div className="form-field full">
          <label htmlFor="pod_customer">Customer</label>
          <input id="pod_customer" value={form.customer} onChange={set('customer')} placeholder="ACME Corporation" />
        </div>
        <div className="form-field full">
          <label htmlFor="pod_url">HCM endpoint</label>
          <input
            id="pod_url"
            value={form.baseUrl}
            onChange={set('baseUrl')}
            placeholder="https://acme-uat.fa.oraclecloud.com"
          />
        </div>
        <div className="form-field full">
          <label htmlFor="pod_user">Service account</label>
          <input id="pod_user" value={form.serviceAccount} onChange={set('serviceAccount')} placeholder="SVC_HDL_UAT" />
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

/** One library report's tile: what this pod returned for it, and Load. */
function ReferenceTiles({ pod }: { pod: Pod }) {
  const reports = useReports();
  const loaded = usePodReference(pod.id);
  const load = useLoadReference(pod.id);
  const run = useRun();
  const ready = pod.serviceAccount && pod.secretSet && pod.status === 'Connected';
  const reason = !pod.canLoad
    ? "You haven't been allowed to load from this pod"
    : ready
      ? undefined
      : 'Set the service account and password, and Test, first';
  // A custom report fills no reference table, so there is nothing to load from it.
  const fillers = reports.data?.filter((report) => report.targetTable);
  if (!fillers?.length) {
    return (
      <div className="ref-tile">
        <div className="ref-head">
          <span className="ref-label">Reference data</span>
        </div>
        <div className="ref-meta">No reports in the Report Library yet</div>
      </div>
    );
  }
  return (
    <>
      {fillers.map((report) => {
        const have = loaded.data?.find((r) => r.table === report.targetTable);
        return (
          <div className="ref-tile" key={report.id}>
            <div className="ref-head">
              <span className="ref-label">{report.name}</span>
              <span className="mono dim">{report.targetTable}</span>
            </div>
            <div className="ref-meta">
              {have
                ? `${plural(have.rows, 'row')} · loaded by ${have.loadedBy} ${relTime(have.loadedAt)}`
                : 'Not loaded yet'}
            </div>
            <Button
              size="sm"
              variant="primary"
              blockedReason={reason}
              disabled={load.isPending}
              aria-label={`Load ${report.name}`}
              onClick={() =>
                quietly(
                  run(
                    () => load.mutateAsync(report.id),
                    (r) => `Loaded ${plural(r.rows, 'row')} into ${r.table}`,
                  ),
                )
              }
            >
              {have ? 'Load again' : 'Load'}
            </Button>
          </div>
        );
      })}
    </>
  );
}

function PodCard({
  pod,
  admin,
  onEdit,
  onDelete,
}: {
  pod: Pod;
  admin: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const test = useTestPod();
  const run = useRun();
  const [misc, setMisc] = useState(false);
  return (
    <article className="pod-card">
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
        <ReferenceTiles pod={pod} />
        {admin && (
          <>
            <div className="ref-tile">
              <div className="ref-head">
                <span className="ref-label">Miscellaneous setup</span>
              </div>
              <div className="ref-meta">{pod.miscSummary || 'Not set up yet'}</div>
              <Button
                size="sm"
                variant={pod.miscSetup ? 'default' : 'primary'}
                aria-label="Miscellaneous setup"
                onClick={() => setMisc(true)}
              >
                {pod.miscSetup ? 'Edit setup' : 'Miscellaneous setup'}
              </Button>
            </div>
            <div className="ref-tile">
              <div className="ref-head">
                <span className="ref-label">Transformation file</span>
              </div>
              <div className="ref-meta">No transformation file uploaded yet</div>
              <Button size="sm" variant="primary" blockedReason={PHASE_2}>
                Upload transformation file
              </Button>
            </div>
          </>
        )}
      </div>
      {misc && <MiscSetupDialog pod={pod} onClose={() => setMisc(false)} />}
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
