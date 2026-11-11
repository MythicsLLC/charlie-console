/* What the chosen thing is, and everything you can do to it.
 *
 * Three things can be chosen and all three land here: a module (nothing under
 * it picked yet), a business object, or one component of one. The map answers
 * "what is inside what"; this answers "what is this, and what happens if I
 * change it".
 *
 * Every move the canvas offers by dragging is also a button here, named for
 * what it will do to this component - because a drag is not reachable from a
 * keyboard, and because "Nest inside Work Relationship" is a promise a drop
 * target cannot make until you let go.
 */

import { Button, Pill, StatePill } from '@charlie/ui';
import { Link } from 'react-router';

import { hasTemplate, type BusinessObject, type Component, type Module, type Workspace } from '../../api/core';
import { plural, relTime } from '../../lib/format';
import { above, movedBy, outOf, placeOf } from './moves';

export interface InspectorProps {
  module: Module;
  /** null when the module itself is what is chosen. */
  bo: BusinessObject | null;
  /** null when the business object, or the module, is what is chosen. */
  component: Component | null;
  workspaces: Workspace[] | undefined;
  modules: Module[];
  onEditName: () => void;
  onTemplate: () => void;
  onRemove: () => void;
  onAdd: () => void;
  onOrder: (ids: number[]) => void;
  onReparent: (parentId: number | null, into: string) => void;
  onMoveObject: (moduleId: number) => void;
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="cat-fact">
      <span className="cat-fact-label">{label}</span>
      <span className="cat-fact-value">{value}</span>
    </div>
  );
}

export function Inspector({
  module,
  bo,
  component,
  workspaces,
  modules,
  onEditName,
  onTemplate,
  onRemove,
  onAdd,
  onOrder,
  onReparent,
  onMoveObject,
}: InspectorProps) {
  const name = component?.name ?? bo?.name ?? module.name;
  const noun = component ? 'component' : bo ? 'business object' : 'module';
  const ready = component ? hasTemplate(component) : true;
  const used = (component && workspaces?.filter((w) => w.componentIds.includes(component.id))) || [];
  const inside = component?.parentId == null ? null : bo?.components.find((c) => c.id === component.parentId);

  return (
    <aside className="cat-inspect" aria-label="Details">
      <header className="cat-inspect-head">
        <p className="cat-trail">{[module.name, bo?.name, inside?.name].filter(Boolean).join(' › ')}</p>
        <h2>
          {name}
          {component ? (
            <StatePill label={ready ? 'Ready to use' : 'Template needed'} />
          ) : (
            <Pill>{bo ? 'Business object' : 'Module'}</Pill>
          )}
        </h2>
      </header>

      <div className="cat-inspect-body">
        <section className="cat-facts" aria-label={`${name} details`}>
          {component ? (
            <>
              <Fact label="Sits inside" value={inside ? inside.name : `${bo?.name ?? module.name} (top level)`} />
              <Fact label="Mandatory" value={component.mandatory ? 'Yes' : 'No — optional'} />
              <Fact
                label="Template"
                value={
                  component.template ? (
                    <>
                      <span className="mono">{component.template.fileName}</span>
                      <span className="dim">
                        {' '}
                        · {plural(component.template.attributeCount, 'attribute')} ·{' '}
                        {relTime(component.template.uploadedAt)}
                      </span>
                    </>
                  ) : (
                    <span className="dim">Not uploaded yet</span>
                  )
                }
              />
              <Fact
                label="Used in"
                value={
                  [
                    component.workspaceCount && plural(component.workspaceCount, 'workspace'),
                    component.ruleCount && plural(component.ruleCount, 'rule'),
                  ]
                    .filter(Boolean)
                    .join(' · ') || <span className="dim">Nowhere yet</span>
                }
              />
              {used.length > 0 && (
                <Fact
                  label="Workspaces"
                  value={
                    <ul className="cat-ws">
                      {used.map((w) => (
                        <li key={w.id}>
                          {/* A new tab: the library is where someone is
                              working, and opening a workspace should not take
                              it away from them. */}
                          <Link to={`/workspaces/${w.id}`} target="_blank" rel="noreferrer">
                            {w.name}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  }
                />
              )}
            </>
          ) : bo ? (
            <>
              <Fact label="Module" value={module.name} />
              <Fact label="Components" value={plural(bo.components.length, 'component')} />
              <Fact label="Ready" value={`${bo.components.filter(hasTemplate).length} of ${bo.components.length}`} />
              <Fact
                label="Nested"
                value={
                  bo.components.some((c) => c.parentId !== null)
                    ? plural(bo.components.filter((c) => c.parentId !== null).length, 'sub-component')
                    : 'Nothing nested'
                }
              />
            </>
          ) : (
            <ModuleFacts module={module} />
          )}
        </section>

        {component && !ready && (
          <p className="field-hint">
            A component&apos;s attributes come from its template, so there is nothing for a workspace to load until one
            is uploaded.
          </p>
        )}

        {(component || bo) && (
          <section aria-label={`Where ${name} sits`}>
            <h3 className="cat-sub">Position</h3>
            {component && bo ? (
              <ComponentMoves bo={bo} component={component} onOrder={onOrder} onReparent={onReparent} />
            ) : (
              <ObjectMoves module={module} modules={modules} onMoveObject={onMoveObject} />
            )}
          </section>
        )}

        <section className="cat-does">
          <h3 className="cat-sub">This {noun}</h3>
          <div className="cat-moves">
            {component && (
              <Button variant={ready ? 'default' : 'primary'} size="sm" onClick={onTemplate}>
                {ready ? 'Replace template' : 'Upload template'}
              </Button>
            )}
            <Button size="sm" onClick={onEditName}>
              Rename
            </Button>
            <Button size="sm" onClick={onAdd}>
              {component ? '+ Sub-component' : bo ? '+ Component' : '+ Business object'}
            </Button>
            <Button size="sm" variant="danger" onClick={onRemove}>
              Delete
            </Button>
          </div>
        </section>
      </div>
    </aside>
  );
}

function ModuleFacts({ module }: { module: Module }) {
  const components = module.businessObjects.flatMap((b) => b.components);
  return (
    <>
      <Fact label="Business objects" value={plural(module.businessObjects.length, 'business object')} />
      <Fact label="Components" value={plural(components.length, 'component')} />
      <Fact
        label="Ready"
        value={components.length ? `${components.filter(hasTemplate).length} of ${components.length}` : '—'}
      />
      <Fact
        label="Nested"
        value={
          components.some((c) => c.parentId !== null)
            ? plural(components.filter((c) => c.parentId !== null).length, 'sub-component')
            : 'Nothing nested'
        }
      />
    </>
  );
}

function ComponentMoves({
  bo,
  component,
  onOrder,
  onReparent,
}: {
  bo: BusinessObject;
  component: Component;
  onOrder: (ids: number[]) => void;
  onReparent: (parentId: number | null, into: string) => void;
}) {
  const { at, of } = placeOf(bo, component);
  const up = movedBy(bo, component, -1);
  const down = movedBy(bo, component, 1);
  const inside = above(bo, component);
  const out = outOf(bo, component);
  const parentName = out?.parent.name ?? null;

  return (
    <>
      <p className="field-hint">
        {component.parentId === null ? `At the top level of ${bo.name}.` : `Inside ${parentName}.`}{' '}
        {at >= 0 && `${at + 1} of ${of}.`} On the map, drag it onto another component to move it inside that one.
      </p>
      <div className="cat-moves">
        <Button
          size="sm"
          blockedReason={up ? undefined : `${component.name} is already first`}
          onClick={() => up && onOrder(up)}
        >
          ↑ Move up
        </Button>
        <Button
          size="sm"
          blockedReason={down ? undefined : `${component.name} is already last`}
          onClick={() => down && onOrder(down)}
        >
          ↓ Move down
        </Button>
        <Button
          size="sm"
          blockedReason={inside ? undefined : `Nothing above ${component.name} for it to go inside`}
          onClick={() => inside && onReparent(inside.id, inside.name)}
        >
          → Nest inside {inside ? inside.name : 'the row above'}
        </Button>
        <Button
          size="sm"
          blockedReason={out ? undefined : `${component.name} is not inside anything`}
          onClick={() =>
            out &&
            onReparent(
              out.to,
              out.to === null ? bo.name : (bo.components.find((c) => c.id === out.to)?.name ?? bo.name),
            )
          }
        >
          ← Move out{parentName ? ` of ${parentName}` : ''}
        </Button>
      </div>
    </>
  );
}

function ObjectMoves({
  module,
  modules,
  onMoveObject,
}: {
  module: Module;
  modules: Module[];
  onMoveObject: (moduleId: number) => void;
}) {
  return (
    <div className="form-field cat-move-to">
      <label htmlFor="cat_move_module">Module</label>
      <select
        id="cat_move_module"
        value={module.id}
        onChange={(e) => {
          const next = Number(e.target.value);
          if (next !== module.id) onMoveObject(next);
        }}
      >
        {modules.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
    </div>
  );
}
