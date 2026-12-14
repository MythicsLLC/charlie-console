/* Users (admin): who can open which workspaces and load from which pods.
 * Identity lives in Neon; access in the server's database. People sign in
 * with SSO as the email given here. */

import { Badge, Button, Checkbox, ConfirmModal, cx, Modal, PageHeader, Panel, Pill, TableWrap } from '@charlie/ui';
import { useState, type FormEvent, type ReactNode } from 'react';

import { useAuthConfig, useSignedIn, type Role } from '../api/auth';
import {
  useCreateUser,
  useDeleteUser,
  usePods,
  useResendInvite,
  useUpdateUser,
  useUsers,
  useWorkspaces,
  type Pod,
  type UserRow,
  type Workspace,
} from '../api/core';
import { ROLE_NAMES } from '../app/pages';
import { plural } from '../lib/format';
import { PageState } from '../lib/Loading';
import { quietly, useRun } from '../lib/useRun';
import { usePageShortcuts } from '../lib/shortcuts';
import { isFound, scrollToFound, useFound } from '../lib/useFound';

function toggle(ids: number[], id: number): number[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}

function PickList<T>({
  items,
  selected,
  onChange,
  title,
  meta,
  empty,
  id,
}: {
  items: T[];
  selected: number[];
  onChange: (ids: number[]) => void;
  title: (item: T) => ReactNode;
  meta: (item: T) => ReactNode;
  empty: string;
  id: (item: T) => number;
}) {
  if (!items.length) return <div className="field-hint">{empty}</div>;
  return (
    <div className="row-list picker-list">
      {items.map((item) => (
        <label className="row-item" key={id(item)}>
          <div className="row-main">
            <Checkbox checked={selected.includes(id(item))} onChange={() => onChange(toggle(selected, id(item)))} />
            <div>
              <div className="row-title">{title(item)}</div>
              <div className="row-meta">{meta(item)}</div>
            </div>
          </div>
        </label>
      ))}
    </div>
  );
}

function AccessFields({
  role,
  workspaces,
  pods,
  value,
  onChange,
  who,
}: {
  role: Role;
  workspaces: Workspace[];
  pods: Pod[];
  value: { workspaceIds: number[]; loadPodIds: number[]; customerPodIds: number[] };
  onChange: (next: typeof value) => void;
  who?: string;
}) {
  const podName = (w: Workspace) => pods.find((p) => p.id === w.podId)?.name ?? 'no pod';
  const podTitle = (p: Pod) => (
    <>
      {p.name} <Badge>{p.env}</Badge>
    </>
  );
  if (role === 'admin') {
    return (
      <p className="pick-intro">
        {who ? (
          <>
            <b>{who}</b> is an administrator and can open every workspace.
          </>
        ) : (
          'Administrators can open every workspace.'
        )}
      </p>
    );
  }
  if (role === 'customer') {
    return (
      <>
        <p className="pick-intro">
          {who ? (
            <>
              Which pods&apos; uploads <b>{who}</b> can see on their dashboard.
            </>
          ) : (
            'A customer signs in to a dashboard of these pods’ uploads — nothing else in the console.'
          )}
        </p>
        <PickList
          items={pods}
          selected={value.customerPodIds}
          onChange={(customerPodIds) => onChange({ ...value, customerPodIds })}
          id={(p) => p.id}
          title={podTitle}
          meta={(p) => p.customer}
          empty="No pods exist yet."
        />
      </>
    );
  }
  return (
    <>
      <p className="pick-intro">
        {who ? (
          <>
            Which workspaces <b>{who}</b> may open.
          </>
        ) : (
          'Can open'
        )}
      </p>
      <PickList
        items={workspaces}
        selected={value.workspaceIds}
        onChange={(workspaceIds) => onChange({ ...value, workspaceIds })}
        id={(w) => w.id}
        title={(w) => w.name}
        meta={podName}
        empty="No workspaces exist yet."
      />
      <p className="pick-intro field-label-gap">
        {who ? (
          <>
            Which pods <b>{who}</b> may load lookups and mandatory fields from.
          </>
        ) : (
          'Can load lookups & mandatory fields from'
        )}
      </p>
      <PickList
        items={pods}
        selected={value.loadPodIds}
        onChange={(loadPodIds) => onChange({ ...value, loadPodIds })}
        id={(p) => p.id}
        title={podTitle}
        meta={(p) => p.customer}
        empty="No pods exist yet."
      />
    </>
  );
}

function AddUser({ workspaces, pods, onClose }: { workspaces: Workspace[]; pods: Pod[]; onClose: () => void }) {
  const create = useCreateUser();
  const mode = useAuthConfig().data?.mode;
  const run = useRun();
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('analyst');
  const [access, setAccess] = useState({
    workspaceIds: [] as number[],
    loadPodIds: [] as number[],
    customerPodIds: [] as number[],
  });

  function submit(event?: FormEvent) {
    event?.preventDefault();
    quietly(
      run(() => create.mutateAsync({ username, email, role, ...access }), `Added ${username.trim()}`).then(onClose),
    );
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title="Add user"
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => submit()} disabled={create.isPending}>
            {mode === 'clerk' ? 'Add and invite' : 'Add user'}
          </Button>
        </>
      }
    >
      <form className="form-grid field-gap" onSubmit={submit}>
        <div className="form-field">
          <label htmlFor="u_name">Username</label>
          <input
            id="u_name"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="new.analyst"
            autoFocus
          />
        </div>
        <div className="form-field">
          <label htmlFor="u_role">Role</label>
          <select id="u_role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            <option value="analyst">Analyst</option>
            <option value="admin">Administrator</option>
            <option value="customer">Customer</option>
          </select>
        </div>
        <div className="form-field full">
          <label htmlFor="u_email">Email</label>
          <input
            id="u_email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@company.com"
          />
          <span className="field-hint">
            {mode === 'clerk'
              ? 'They are emailed an invitation to this address. All they do is set a password.'
              : 'They sign in with SSO as this address; the first sign-in links their account.'}
          </span>
        </div>
        <button type="submit" hidden />
      </form>
      <AccessFields role={role} workspaces={workspaces} pods={pods} value={access} onChange={setAccess} />
    </Modal>
  );
}

function EditAccess({
  user,
  workspaces,
  pods,
  onClose,
}: {
  user: UserRow;
  workspaces: Workspace[];
  pods: Pod[];
  onClose: () => void;
}) {
  const update = useUpdateUser();
  const run = useRun();
  const [access, setAccess] = useState({
    workspaceIds: user.workspaceIds,
    loadPodIds: user.loadPodIds,
    customerPodIds: user.customerPodIds,
  });
  const admin = user.role === 'admin';

  function save() {
    const body =
      user.role === 'customer'
        ? { customerPodIds: access.customerPodIds }
        : { workspaceIds: access.workspaceIds, loadPodIds: access.loadPodIds };
    quietly(run(() => update.mutateAsync({ id: user.id, ...body }), 'Access updated').then(onClose));
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${user.username} — access`}
      foot={
        admin ? (
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        ) : (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" onClick={save} disabled={update.isPending}>
              Save
            </Button>
          </>
        )
      }
    >
      <AccessFields
        role={user.role}
        workspaces={workspaces}
        pods={pods}
        value={access}
        onChange={setAccess}
        who={user.username}
      />
    </Modal>
  );
}

export function UsersPage() {
  const me = useSignedIn();
  const users = useUsers();
  const workspaces = useWorkspaces();
  const pods = usePods();
  const remove = useDeleteUser();
  const resend = useResendInvite();
  const run = useRun();
  const [dialog, setDialog] = useState<{ kind: 'add' } | { kind: 'access' | 'delete'; user: UserRow } | null>(null);
  // The person the console's search was looking for, if it opened this page.
  const [found] = useFound();
  // The page's own key: the one button in its header.
  usePageShortcuts([{ key: 'n', label: 'Add user', run: () => setDialog({ kind: 'add' }) }]);
  const close = () => setDialog(null);

  if (!users.data || !workspaces.data || !pods.data)
    return <PageState error={users.error ?? workspaces.error ?? pods.error} />;
  const ws = workspaces.data;
  const podList = pods.data;
  const wsName = (id: number) => ws.find((w) => w.id === id)?.name ?? '—';
  const podName = (id: number) => podList.find((p) => p.id === id)?.name ?? '—';

  return (
    <div className="page">
      <PageHeader
        title="Users"
        intro="Access is granted per workspace."
        actions={
          <Button variant="primary" onClick={() => setDialog({ kind: 'add' })}>
            + Add user
          </Button>
        }
      />
      <Panel>
        <TableWrap label="Users">
          <table className="table">
            <thead>
              <tr>
                <th>User</th>
                <th>Role</th>
                <th>Can open</th>
                <th>Can load from</th>
                {/* The actions column. Named for a screen reader and for
                    nobody else: a header with nothing in it leaves the
                    cells under it belonging to no column. */}
                <th>
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {users.data.map((user) => {
                // The one the console's search was looking for, where the
                // page was opened that way: marked, and scrolled to.
                const marked = isFound(found, user.username) || isFound(found, user.displayName);
                return (
                  <tr key={user.id} className={cx(marked && 'is-found')} ref={scrollToFound(marked)}>
                    <td>
                      <b>{user.username}</b> {!user.active && <Pill tone="danger">Inactive</Pill>}{' '}
                      {/* Added and emailed, but they have not set a password
                          yet: worth seeing, because the answer to "why can
                          they not get in" is usually here. */}
                      {user.invited && <Pill tone="warning">Invited</Pill>}
                      {user.email && <div className="dim">{user.email}</div>}
                    </td>
                    <td>{ROLE_NAMES[user.role]}</td>
                    <td>
                      {user.role === 'customer' ? (
                        <>
                          <span className="dim">Upload dashboard:</span> {user.customerPodIds.map(podName).join(', ')}
                        </>
                      ) : user.role === 'admin' ? (
                        <span className="dim">every workspace</span>
                      ) : user.workspaceIds.length ? (
                        user.workspaceIds.map(wsName).join(', ')
                      ) : (
                        <span className="dim">nothing yet</span>
                      )}
                    </td>
                    <td>
                      {user.role === 'customer' ? (
                        <span className="dim">—</span>
                      ) : user.role === 'admin' ? (
                        <span className="dim">every pod</span>
                      ) : user.loadPodIds.length ? (
                        user.loadPodIds.map(podName).join(', ')
                      ) : (
                        <span className="dim">no pods</span>
                      )}
                    </td>
                    <td className="right">
                      {user.invited && (
                        <>
                          <Button
                            size="sm"
                            disabled={resend.isPending}
                            onClick={() =>
                              quietly(run(() => resend.mutateAsync(user.id), `Invitation sent to ${user.email}`))
                            }
                          >
                            Resend invite
                          </Button>{' '}
                        </>
                      )}
                      <Button size="sm" onClick={() => setDialog({ kind: 'access', user })}>
                        Access
                      </Button>{' '}
                      <Button
                        size="sm"
                        variant="danger"
                        blockedReason={
                          user.id === me.id ? 'You cannot remove the account you are signed in as' : undefined
                        }
                        onClick={() => setDialog({ kind: 'delete', user })}
                      >
                        Delete
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      </Panel>

      {dialog?.kind === 'add' && <AddUser workspaces={ws} pods={podList} onClose={close} />}
      {dialog?.kind === 'access' && <EditAccess user={dialog.user} workspaces={ws} pods={podList} onClose={close} />}
      {dialog?.kind === 'delete' && (
        <ConfirmModal
          open
          onOpenChange={(open) => !open && close()}
          title="Delete user"
          confirmLabel="Delete user"
          danger
          onConfirm={() => run(() => remove.mutateAsync(dialog.user.id), 'User deleted')}
        >
          Remove <b>{dialog.user.username}</b> and their access to{' '}
          {plural(dialog.user.role === 'admin' ? ws.length : dialog.user.workspaceIds.length, 'workspace')}? They are
          signed out at once.
        </ConfirmModal>
      )}
    </div>
  );
}
