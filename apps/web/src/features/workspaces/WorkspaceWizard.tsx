/* Creating (or cloning) an HDL workspace: Details, HDL structure, Access,
 * Review. Administrators only; the API enforces that too. */

import { Button, Checkbox, cx, EmptyNote, Modal, PodChip, UserChip, useToast } from '@charlie/ui';
import { useState } from 'react';
import { useNavigate } from 'react-router';

import { useSignedIn } from '../../api/auth';
import { useCatalog, useCreateWorkspace, usePods, useUsers, type Workspace } from '../../api/core';
import { plural } from '../../lib/format';
import { quietly, useRun } from '../../lib/useRun';
import { countSelection, onlyTakeable, untakeableNames } from './structure';
import { StructurePicker } from './StructurePicker';

const STEPS = ['Details', 'HDL structure', 'Access', 'Review'];

export function WorkspaceWizard({ source, onClose }: { source?: Workspace; onClose: () => void }) {
  const me = useSignedIn();
  const pods = usePods();
  const catalog = useCatalog();
  const users = useUsers();
  const create = useCreateWorkspace();
  const run = useRun();
  const toast = useToast();
  const navigate = useNavigate();
  const cloning = !!source;

  const [step, setStep] = useState(1);
  const [name, setName] = useState(source ? `${source.name} (copy)` : '');
  const [podId, setPodId] = useState<number | null>(source?.podId ?? null);
  const [selected, setSelected] = useState<Set<number>>(new Set(source?.componentIds ?? []));
  const [members, setMembers] = useState<Set<number>>(new Set(source?.memberIds ?? []));

  const podList = pods.data ?? [];
  const chosenPod = podList.find((p) => p.id === (podId ?? podList[0]?.id));
  // A component with no golden template has nothing for a workspace to load,
  // and the API skips it. Cloning is where that bites without anybody having
  // ticked anything: the source may carry one whose template has since gone
  // from the library. So the selection is what can actually be taken, and
  // what cannot is named rather than dropped in silence.
  const catalogData = catalog.data ?? [];
  const takeable = onlyTakeable(catalogData, selected);
  const unavailable = untakeableNames(catalogData, selected);
  const counts = countSelection(catalogData, takeable);
  const analysts = (users.data ?? []).filter((u) => u.role === 'analyst' && u.active);
  const ready = name.trim() && counts.components > 0 && chosenPod;

  function next() {
    if (step === 1 && !name.trim()) return toast('Give the workspace a name first');
    if (step === 1 && !chosenPod) return toast('Add a pod first — a workspace has to run on one');
    if (step === 2 && !counts.components) return toast('Select at least one HDL component');
    setStep(step + 1);
  }

  function submit() {
    if (!chosenPod) return;
    quietly(
      run(
        () =>
          create.mutateAsync({
            name: name.trim(),
            podId: chosenPod.id,
            componentIds: [...takeable],
            memberIds: [...members],
            ...(source ? { cloneFrom: source.id } : {}),
          }),
        (created) =>
          cloning && created.copiedRules
            ? `Cloned "${created.name}" with ${plural(created.copiedRules, 'rule')}`
            : `Workspace "${created.name}" created`,
        // A clone copies every component, every rule and every attribute
        // setting of the workspace it came from, and even a new one is a
        // row per component in the catalog that was picked.
        {
          key: 'workspace:new',
          title: source ? `Cloning ${source.name}` : `Creating ${name.trim()}`,
          detail: `${chosenPod.name} · ${plural(counts.components, 'component')}`,
        },
      ).then((created) => {
        // The server has the last word on what was ready, and says what it
        // left out. Nothing here should have asked for one, so this is the
        // case where a template went while the dialog was open.
        if (created.skippedComponents.length) {
          toast(`Skipped ${created.skippedComponents.join(', ')} — no template in the HDL Library`, 'error');
        }
        onClose();
        navigate(`/workspaces/${created.id}`);
      }),
    );
  }

  const body = [
    // 1. Details
    <div className="form-grid" key="details">
      <div className="form-field full">
        <label htmlFor="wsb_name">Workspace name</label>
        <input
          id="wsb_name"
          value={name}
          placeholder="ACME UAT Migration"
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </div>
      <div className="form-field full">
        <label htmlFor="wsb_pod">Pod</label>
        <select id="wsb_pod" value={chosenPod?.id ?? ''} onChange={(e) => setPodId(Number(e.target.value))}>
          {podList.map((pod) => (
            <option key={pod.id} value={pod.id}>
              {pod.name} — {pod.customer} ({pod.env})
            </option>
          ))}
        </select>
        <span className="field-hint">
          A pod is the customer and its HCM instance together. The workspace inherits both.
        </span>
      </div>
    </div>,

    // 2. HDL structure
    <div key="structure">
      <p className="pick-intro">
        Pick the HDL catalog entries this workspace should carry. The chosen modules, business objects and components
        become its structure tree — only these are loadable and validatable here.{' '}
        <b>{plural(counts.components, 'component')} selected.</b>
      </p>
      {unavailable.length > 0 && (
        <div className="verdict warn">
          <b>
            {plural(unavailable.length, 'component')} cannot be taken: {unavailable.join(', ')}
          </b>
          <p>
            {unavailable.length === 1 ? 'It has' : 'They have'} no template in the HDL Library, and a component&apos;s
            attributes come from its template — so there would be nothing for this workspace to load.{' '}
            {cloning ? 'The rest of the clone comes across as it is.' : 'Upload the .dat file in the library first.'}
          </p>
        </div>
      )}
      <StructurePicker catalog={catalogData} selected={takeable} onChange={setSelected} />
    </div>,

    // 3. Access
    <div key="access">
      <p className="pick-intro">
        Grant analysts access to this workspace. Administrators reach every workspace by default.
      </p>
      <div className="row-list picker-list">
        <div className="row-item">
          <div className="row-main">
            <Checkbox checked disabled aria-label={`${me.username} always has access`} />
            <div>
              <div className="row-title">{me.username}</div>
              <div className="row-meta">Administrator — always has access</div>
            </div>
          </div>
        </div>
        {analysts.length ? (
          analysts.map((user) => (
            <label className="row-item" key={user.id}>
              <div className="row-main">
                <Checkbox
                  checked={members.has(user.id)}
                  onChange={() => {
                    const nextMembers = new Set(members);
                    if (nextMembers.has(user.id)) nextMembers.delete(user.id);
                    else nextMembers.add(user.id);
                    setMembers(nextMembers);
                  }}
                />
                <div>
                  <div className="row-title">{user.username}</div>
                  <div className="row-meta">Analyst · {plural(user.workspaceIds.length, 'workspace')} today</div>
                </div>
              </div>
            </label>
          ))
        ) : (
          <EmptyNote>No analyst accounts exist yet.</EmptyNote>
        )}
      </div>
    </div>,

    // 4. Review
    <div key="review">
      <div className="summary-list">
        <div className="summary-row">
          <span className="k">Workspace</span>
          <span className="v">{name.trim() || '—'}</span>
        </div>
        <div className="summary-row">
          <span className="k">Pod</span>
          <span className="v">
            {chosenPod ? (
              <>
                <PodChip>{chosenPod.name}</PodChip> {chosenPod.customer} ({chosenPod.env})
              </>
            ) : (
              '—'
            )}
          </span>
        </div>
        <div className="summary-row">
          <span className="k">Endpoint</span>
          <span className="v mono">{chosenPod?.baseUrl || '—'}</span>
        </div>
        <div className="summary-row">
          <span className="k">HDL structure</span>
          <span className="v">
            {plural(counts.modules, 'module')} · {plural(counts.businessObjects, 'business object')} ·{' '}
            {plural(counts.components, 'component')}
          </span>
        </div>
        <div className="summary-row">
          <span className="k">Members</span>
          <span className="v">
            <UserChip name={me.username} admin />{' '}
            {analysts
              .filter((u) => members.has(u.id))
              .map((u) => (
                <UserChip key={u.id} name={u.username} />
              ))}
          </span>
        </div>
        {source && (
          <div className="summary-row">
            <span className="k">Copied from</span>
            <span className="v">{source.name} — its rules come too, for components you kept</span>
          </div>
        )}
      </div>
      {!ready && (
        <EmptyNote>
          Still needs{' '}
          {[!name.trim() && 'a name', !counts.components && 'at least one HDL component'].filter(Boolean).join(' and ')}
          .
        </EmptyNote>
      )}
    </div>,
  ];

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={source ? `Clone ${source.name}` : 'New HDL workspace'}
      foot={
        <>
          {step === 1 ? (
            <Button onClick={onClose}>Cancel</Button>
          ) : (
            <Button onClick={() => setStep(step - 1)}>Back</Button>
          )}
          {step < 4 ? (
            <Button variant="primary" onClick={next}>
              Next
            </Button>
          ) : (
            <Button variant="primary" onClick={submit} disabled={!ready || create.isPending}>
              {cloning ? 'Create clone' : 'Create workspace'}
            </Button>
          )}
        </>
      }
    >
      <div className="wizard-steps">
        {STEPS.map((label, i) => (
          <div key={label} className={cx('wizard-step', step >= i + 1 && 'active', step > i + 1 && 'done')}>
            <div className="bar" />
            <span className="wizard-step-label">{label}</span>
          </div>
        ))}
      </div>
      {body[step - 1]}
    </Modal>
  );
}
