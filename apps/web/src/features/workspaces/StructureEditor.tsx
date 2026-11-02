/* Changing a workspace's HDL structure after it exists: add or remove
 * components, or take components across from another workspace. Copying
 * only ever adds.
 *
 * It saves as it is clicked, like the rest of the console's editors. Adding
 * is free to do and free to undo - a component that has just joined holds
 * nothing, so it takes nothing with it if it leaves again - and a tick goes
 * straight in.
 *
 * Removing is the one that destroys something. A component that leaves takes
 * everything this workspace held for it: the rules attached to it, the rows
 * transformed into its staging table, and the copy of the attributes that
 * named that table's columns. That is also what makes adding it again a
 * fresh copy of the library's template rather than the shape it had the last
 * time it was here. There is no Save button to think twice at any more, so
 * the thinking happens where the destruction does: an untick asks, once, and
 * then it is done. Nothing else in the console takes a customer's rows out
 * without asking either. */

import { Button, ConfirmModal, Modal, useToast } from '@charlie/ui';
import { useMemo, useState } from 'react';

import { flattenCatalog, useCatalog, useUpdateWorkspace, useWorkspaces, type Workspace } from '../../api/core';
import { plural } from '../../lib/format';
import { SaveLine } from '../../lib/SaveLine';
import { useAutosave } from '../../lib/useAutosave';
import { countSelection, hasTemplate, toggleOne } from './structure';
import { StructurePicker } from './StructurePicker';

export function StructureEditor({ workspace, onClose }: { workspace: Workspace; onClose: () => void }) {
  const catalog = useCatalog();
  const workspaces = useWorkspaces();
  const update = useUpdateWorkspace();
  const toast = useToast();

  const original = useMemo(() => new Set(workspace.componentIds), [workspace.componentIds]);
  const [selected, setSelected] = useState<Set<number>>(new Set(workspace.componentIds));
  const [copyFrom, setCopyFrom] = useState<number | null>(null);
  // An untick waiting to be answered for: which components would leave, and
  // the selection that would be saved once it is.
  const [leaving, setLeaving] = useState<{ ids: number[]; next: Set<number> } | null>(null);

  const entries = flattenCatalog(catalog.data ?? []);
  const nameOf = (id: number) => entries.find((e) => e.component.id === id)?.component.name ?? `#${id}`;
  const added = [...selected].filter((id) => !original.has(id));
  const removed = [...original].filter((id) => !selected.has(id));
  const counts = countSelection(catalog.data ?? [], selected);

  const others = (workspaces.data ?? []).filter((w) => w.id !== workspace.id);
  const source = others.find((w) => w.id === copyFrom);
  // Measured against the saved structure, so ticking a row doesn't make it
  // vanish. A component the other workspace carries but the library has no
  // template for is not offered: it would be skipped on save.
  const copyRows = source
    ? entries.filter(
        (e) =>
          source.componentIds.includes(e.component.id) && !original.has(e.component.id) && hasTemplate(e.component),
      )
    : [];
  // Why the rest of that workspace is not offered, counted apart: one is
  // nothing to do (it is already here) and the other is a missing file.
  const alreadyHere = source ? source.componentIds.filter((id) => original.has(id)).length : 0;
  const noTemplate = source
    ? source.componentIds.filter((id) => !original.has(id) && !copyRows.some((e) => e.component.id === id)).length
    : 0;

  const ids = (set: Set<number>): number[] => [...set].sort((a, b) => a - b);

  const auto = useAutosave({
    initial: ids(original),
    // The server refuses a workspace that carries nothing, and saying so
    // here is better than sending it to be told.
    can: (chosen: number[]) => (chosen.length ? '' : 'a workspace carries at least one component'),
    save: async (chosen: number[]) => {
      const saved = await update.mutateAsync({ id: workspace.id, componentIds: chosen });
      // Nothing in the picker can ask for a component with no template, so
      // this is one whose template went while the dialog was open.
      if (saved.skippedComponents.length) {
        toast(`Skipped ${saved.skippedComponents.join(', ')} — no template in the HDL Library`, 'error');
      }
      // What the save destroyed, where it destroyed anything: a rule
      // detached is a decision undone and a staged row is the customer's
      // data, so neither goes by with only a line in the footer. The rest of
      // the time that line is the whole of what needs saying.
      const said = [
        saved.droppedRules ? `${plural(saved.droppedRules, 'rule')} detached` : '',
        saved.droppedRows ? `${plural(saved.droppedRows, 'staged row')} dropped` : '',
      ].filter(Boolean);
      if (said.length) toast(`${plural(saved.removedComponents, 'component')} removed — ${said.join(', ')}`);
      return saved;
    },
  });

  // The rules an untick would detach, for the question it has to answer.
  const leavingRules = (leaving?.ids ?? []).reduce(
    (total, id) => total + (workspace.rulesByComponent[String(id)] ?? 0),
    0,
  );

  const write = (next: Set<number>) => {
    setSelected(next);
    auto.flush(ids(next));
  };

  /** A tick saves itself. An untick asks first: what it takes with it cannot
   *  be put back by ticking the box again. */
  function choose(next: Set<number>) {
    // Nothing left to carry is not a structure, so it is refused before it
    // is asked about: the boxes stay as they are and the footer says why.
    if (!next.size) return auto.flush([]);
    const going = [...original].filter((id) => selected.has(id) && !next.has(id));
    if (!going.length) return write(next);
    // The box answers at once, so the picker does not fight the pointer; the
    // save waits for the question below to be answered.
    setSelected(next);
    setLeaving({ ids: going, next });
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${workspace.name} — structure`}
      footLeft={<SaveLine state={auto.state} idle="Saves as you tick and untick" />}
      foot={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <p className="pick-intro">
        What <b>{workspace.name}</b> carries. A tick goes in as you make it; an untick asks first, because a component
        that leaves takes its transformed rows with it. <b>{plural(counts.components, 'component')} selected.</b>
      </p>

      {others.length > 0 && (
        <div className="assist spaced">
          <div className="form-field full">
            <label htmlFor="st_copy">Take components from another workspace</label>
            <select
              id="st_copy"
              value={copyFrom ?? ''}
              onChange={(e) => setCopyFrom(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">Choose a workspace…</option>
              {others.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </div>
          {!source && (
            <span className="field-hint">
              Only components this workspace does not already carry are offered — copying adds, it never replaces.
            </span>
          )}
          {source && !copyRows.length && (
            <div className="field-hint hint-gap">
              {source.name} has nothing {workspace.name} does not already carry.
            </div>
          )}
          {copyRows.length > 0 && (
            <div className="copy-list">
              {copyRows.map((e) => (
                <label className="copy-row" key={e.component.id}>
                  <input
                    type="checkbox"
                    className="checkbox"
                    checked={selected.has(e.component.id)}
                    onChange={() => choose(toggleOne(e.component.id, selected))}
                  />
                  <span className="copy-name">{e.component.name}</span>
                  <span className="copy-path">
                    {e.module.name} › {e.businessObject.name}
                  </span>
                </label>
              ))}
            </div>
          )}
          {alreadyHere > 0 && (
            <div className="field-hint hint-gap-sm">{plural(alreadyHere, 'component')} left out — already here.</div>
          )}
          {noTemplate > 0 && (
            <div className="field-hint hint-gap-sm">
              {plural(noTemplate, 'component')} left out — no template in the HDL Library, so there would be nothing for
              this workspace to load.
            </div>
          )}
        </div>
      )}

      {added.length > 0 && (
        <div className="verdict ok">
          <b>Adding {plural(added.length, 'component')}</b> {added.map(nameOf).join(', ')}
        </div>
      )}
      {removed.length > 0 && (
        <div className="verdict warn">
          <b>Waiting on an answer</b> {removed.map(nameOf).join(', ')}
        </div>
      )}

      <div className="stack-gap">
        <StructurePicker
          catalog={catalog.data ?? []}
          selected={selected}
          onChange={choose}
          highlight={new Set(added)}
          // What it carries today stays tickable - and untickable - however
          // the library has moved since.
          already={original}
        />
      </div>
      {leaving && (
        <ConfirmModal
          open
          onOpenChange={(open) => {
            if (open) return;
            // Answered with no, or dismissed: the boxes go back to what is
            // saved, because what is on screen is what this workspace has.
            setSelected(new Set(original));
            setLeaving(null);
          }}
          title={leaving.ids.length === 1 ? `Remove ${nameOf(leaving.ids[0]!)}?` : 'Remove these components?'}
          confirmLabel={leaving.ids.length === 1 ? 'Remove it' : `Remove ${plural(leaving.ids.length, 'component')}`}
          danger
          onConfirm={() => {
            const next = leaving.next;
            setLeaving(null);
            write(next);
          }}
        >
          <b>{leaving.ids.map(nameOf).join(', ')}</b> leaves {workspace.name} and takes everything this workspace held
          for it: the rows transformed into its staging table, how this workspace loaded its attributes, and where it
          stood in the journey.
          {leavingRules > 0 &&
            ` ${plural(leavingRules, 'rule')} attached to it ${leavingRules === 1 ? 'is' : 'are'} detached.`}{' '}
          The customer&apos;s uploaded workbook stays. Adding it back later starts it again from the library&apos;s
          template as it stands then.
        </ConfirmModal>
      )}
    </Modal>
  );
}

/** Read-only view of a structure, for analysts. */
export function StructureView({ workspace, onClose }: { workspace: Workspace; onClose: () => void }) {
  const catalog = useCatalog();
  const have = new Set(workspace.componentIds);
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${workspace.name} — structure`}
      foot={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {(catalog.data ?? [])
        .filter((m) => m.businessObjects.some((bo) => bo.components.some((c) => have.has(c.id))))
        .map((module) => (
          <div className="pick-group" key={module.id}>
            <div className="pick-head">
              <span>{module.name}</span>
            </div>
            <div className="pick-body">
              {module.businessObjects
                .filter((bo) => bo.components.some((c) => have.has(c.id)))
                .map((bo) => (
                  <div key={bo.id}>
                    <div className="pick-bo-head static">
                      <span>{bo.name}</span>
                    </div>
                    <div className="pick-comps indented">
                      {bo.components
                        .filter((c) => have.has(c.id))
                        .map((c) => (
                          <span className="pick-comp" key={c.id}>
                            {c.name}
                          </span>
                        ))}
                    </div>
                  </div>
                ))}
            </div>
          </div>
        ))}
    </Modal>
  );
}
