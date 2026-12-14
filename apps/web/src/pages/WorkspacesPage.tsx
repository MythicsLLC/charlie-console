/* Workspaces list. Administrators create, clone, restructure and delete;
 * analysts see the ones they're members of. Opening one is Phase 2. */

import { Button, ConfirmModal, EmptyNote, PageHeader, Panel, PodChip } from '@charlie/ui';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { useSignedIn } from '../api/auth';
import { usePods, useDeleteWorkspace, useWorkspaces, type Workspace } from '../api/core';
import { StructureEditor, StructureView } from '../features/workspaces/StructureEditor';
import { WorkspaceWizard } from '../features/workspaces/WorkspaceWizard';
import { plural } from '../lib/format';
import { PageState } from '../lib/Loading';
import { usePageShortcuts } from '../lib/shortcuts';
import { useRun } from '../lib/useRun';

type Dialog =
  | { kind: 'new' }
  | { kind: 'clone'; workspace: Workspace }
  | { kind: 'structure'; workspace: Workspace }
  | { kind: 'delete'; workspace: Workspace };

export function WorkspacesPage() {
  const me = useSignedIn();
  const admin = me.role === 'admin';
  const workspaces = useWorkspaces();
  const pods = usePods();
  const remove = useDeleteWorkspace();
  const run = useRun();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  /* The page's own keys: the button in its header, where this account has it
   * - an analyst is given workspaces rather than making them - and the row
   * at the top of the list, which is what most people came here to open.
   * The other row buttons have none: which workspace they would act on is
   * the question, and a key cannot point at a row. */
  const first = workspaces.data?.[0] ?? null;
  usePageShortcuts([
    ...(admin ? [{ key: 'n', label: 'New workspace', run: () => setDialog({ kind: 'new' }) }] : []),
    {
      key: 'o',
      label: first ? `Open ${first.name}` : 'Open the first workspace — there are none yet',
      disabled: !first,
      run: () => first && navigate(`/workspaces/${first.id}`),
    },
  ]);
  const close = () => setDialog(null);

  if (!workspaces.data) return <PageState error={workspaces.error} />;
  const podOf = (w: Workspace) => pods.data?.find((p) => p.id === w.podId);

  return (
    <div className="page">
      <PageHeader
        title={admin ? 'Workspaces' : 'My workspaces'}
        intro={admin ? 'Each pairs a pod with part of the HDL catalog.' : 'Open one to start working.'}
        actions={
          admin && (
            <Button variant="primary" onClick={() => setDialog({ kind: 'new' })}>
              + New workspace
            </Button>
          )
        }
      />
      <Panel>
        <div className="row-list">
          {workspaces.data.length ? (
            workspaces.data.map((workspace) => {
              const pod = podOf(workspace);
              return (
                <div className="row-item" key={workspace.id}>
                  <div className="row-main">
                    <div>
                      <div className="row-title">
                        {workspace.name}{' '}
                        {pod ? <PodChip>{pod.name}</PodChip> : <span className="pod-chip dim">unassigned</span>}
                      </div>
                      {/* The schema the rows are held in, and a count of
                          tables holding none, are plumbing: they are on the
                          workspace's own page, where they are acted on.
                          Staged rows are said here only once there are
                          some, because that is when they change what the
                          workspace is. */}
                      <div className="row-meta">
                        {pod ? `${pod.customer} · ${pod.env} · ` : ''}
                        {plural(workspace.componentIds.length, 'component')} · {plural(workspace.ruleCount, 'rule')}
                        {!!workspace.storage?.rows &&
                          ` · ${workspace.storage.rows.toLocaleString()} staged ${
                            workspace.storage.rows === 1 ? 'row' : 'rows'
                          }`}
                      </div>
                    </div>
                  </div>
                  <div className="row-actions">
                    <Button size="sm" onClick={() => setDialog({ kind: 'structure', workspace })}>
                      {admin ? 'Edit structure' : 'Structure'}
                    </Button>
                    {admin && (
                      <Button size="sm" onClick={() => setDialog({ kind: 'clone', workspace })}>
                        Clone
                      </Button>
                    )}
                    <Link className="btn btn-sm btn-primary" to={`/workspaces/${workspace.id}`}>
                      Open
                    </Link>
                    {admin && (
                      <Button size="sm" variant="danger" onClick={() => setDialog({ kind: 'delete', workspace })}>
                        Delete
                      </Button>
                    )}
                  </div>
                </div>
              );
            })
          ) : (
            <EmptyNote
              action={
                admin && (
                  <Button variant="primary" onClick={() => setDialog({ kind: 'new' })}>
                    + New workspace
                  </Button>
                )
              }
            >
              {admin ? 'No workspaces yet.' : 'Nothing has been assigned to you yet. Ask an administrator for access.'}
            </EmptyNote>
          )}
        </div>
      </Panel>

      {dialog?.kind === 'new' && <WorkspaceWizard onClose={close} />}
      {dialog?.kind === 'clone' && <WorkspaceWizard source={dialog.workspace} onClose={close} />}
      {dialog?.kind === 'structure' &&
        (admin ? (
          <StructureEditor workspace={dialog.workspace} onClose={close} />
        ) : (
          <StructureView workspace={dialog.workspace} onClose={close} />
        ))}
      {dialog?.kind === 'delete' && (
        <ConfirmModal
          open
          onOpenChange={(open) => !open && close()}
          title="Delete workspace"
          confirmLabel="Delete workspace"
          danger
          onConfirm={() => run(() => remove.mutateAsync(dialog.workspace.id), 'Workspace deleted')}
        >
          Delete <b>{dialog.workspace.name}</b>? Its run history goes with it and members lose access. Library rules are
          untouched.
        </ConfirmModal>
      )}
    </div>
  );
}
