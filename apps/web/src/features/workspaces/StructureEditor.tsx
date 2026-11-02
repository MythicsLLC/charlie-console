/* Changing a workspace's HDL structure after it exists: add or remove
 * components, or take components across from another workspace. Copying
 * only ever adds.
 *
 * Removing is the one that destroys something. A component that leaves takes
 * everything this workspace held for it: the rules attached to it, the rows
 * transformed into its staging table, and the copy of the attributes that
 * named that table's columns. That is also what makes adding it again a
 * fresh copy of the library's template rather than the shape it had the last
 * time it was here, so the dialog says so before anybody saves. */

import { Button, Modal, useToast } from '@charlie/ui';
import { useMemo, useState } from 'react';

import { flattenCatalog, useCatalog, useUpdateWorkspace, useWorkspaces, type Workspace } from '../../api/core';
import { plural } from '../../lib/format';
import { quietly, useRun } from '../../lib/useRun';
import { countSelection, hasTemplate, toggleOne } from './structure';
import { StructurePicker } from './StructurePicker';

export function StructureEditor({ workspace, onClose }: { workspace: Workspace; onClose: () => void }) {
  const catalog = useCatalog();
  const workspaces = useWorkspaces();
  const update = useUpdateWorkspace();
  const run = useRun();
  const toast = useToast();

  const original = useMemo(() => new Set(workspace.componentIds), [workspace.componentIds]);
  const [selected, setSelected] = useState<Set<number>>(new Set(workspace.componentIds));
  const [copyFrom, setCopyFrom] = useState<number | null>(null);

  const entries = flattenCatalog(catalog.data ?? []);
  const nameOf = (id: number) => entries.find((e) => e.component.id === id)?.component.name ?? `#${id}`;
  const added = [...selected].filter((id) => !original.has(id));
  const removed = [...original].filter((id) => !selected.has(id));
  const losing = removed
    .map((id) => ({ id, rules: workspace.rulesByComponent[String(id)] ?? 0 }))
    .filter((x) => x.rules > 0);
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

  function save() {
    quietly(
      run(
        () => update.mutateAsync({ id: workspace.id, componentIds: [...selected] }),
        (saved) => {
          // Nothing in the picker can ask for a component with no template,
          // so this is one whose template went while the dialog was open.
          if (saved.skippedComponents.length) {
            toast(`Skipped ${saved.skippedComponents.join(', ')} — no template in the HDL Library`, 'error');
          }
          // What the save destroyed, where it destroyed anything: a rule
          // detached is a decision undone, and a staged row is the customer's
          // data, so neither passes without being said.
          const said = [
            saved.droppedRules ? `${plural(saved.droppedRules, 'rule')} detached` : '',
            saved.droppedRows ? `${plural(saved.droppedRows, 'staged row')} dropped` : '',
          ].filter(Boolean);
          return said.length ? `Structure saved — ${said.join(', ')}` : 'Structure saved';
        },
      ).then(onClose),
    );
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${workspace.name} — structure`}
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={!counts.components || update.isPending}>
            Save structure
          </Button>
        </>
      }
    >
      <p className="pick-intro">
        What <b>{workspace.name}</b> carries. Tick to add, untick to remove.{' '}
        <b>{plural(counts.components, 'component')} selected.</b>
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
                    onChange={() => setSelected(toggleOne(e.component.id, selected))}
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
          <b>Removing {plural(removed.length, 'component')}</b> {removed.map(nameOf).join(', ')}
          {losing.length > 0 && (
            <ul>
              {losing.map((x) => (
                <li key={x.id}>
                  {nameOf(x.id)} — {plural(x.rules, 'rule')} detached
                </li>
              ))}
            </ul>
          )}
          <p>
            Each takes everything {workspace.name} held for it: its transformed rows and the table holding them, and how
            this workspace loaded its attributes. The customer&apos;s uploaded workbook stays. Adding one back later
            starts it again from the library&apos;s template as it stands then.
          </p>
        </div>
      )}

      <div className="stack-gap">
        <StructurePicker
          catalog={catalog.data ?? []}
          selected={selected}
          onChange={setSelected}
          highlight={new Set(added)}
          // What it carries today stays tickable - and untickable - however
          // the library has moved since.
          already={original}
        />
      </div>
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
