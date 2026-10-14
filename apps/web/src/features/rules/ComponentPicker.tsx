/* Choosing what a rule is written for: module, then business object, then
 * component.
 *
 * Three lists, each narrowed by the one before it, rather than one list of
 * every component in the catalog. The catalog runs to hundreds of them, and a
 * single dropdown of "Module › Business object › Component" is a scroll
 * nobody can aim at.
 *
 * The three also say how wide the rule reaches, which is the same question
 * asked from the other end:
 *
 *   module = any                         -> global, every component there is
 *   component = all components of <BO>   -> that business object's components
 *   component = one of them              -> that component alone
 *
 * The wider two are written over `staging` - the component being validated,
 * whichever one that is - so this choice decides what the SQL below it can
 * name. Every step leaves a reach that means something, so there is no
 * half-chosen state to guard against.
 *
 * The reach of a rule that already exists can be changed here too: it could
 * be filed against the wrong component as easily as it could be written
 * wrong. The SQL is verified against wherever it lands, and the rule goes
 * back to draft, because what it was approved against is gone. Only a
 * built-in rule is shown and not offered: it is generated for each component
 * as it runs, so there is nothing to move it to. */

import { useMemo } from 'react';

import type { BusinessObject, ComponentPath, Module } from '../../api/core';
import { ANY_COMPONENT, reachLabel, type Reach } from './reach';

const ANY_MODULE = -1;

/** The catalog as the three lists need it, in catalog order. */
function catalogOf(entries: ComponentPath[]): Module[] {
  const modules: Module[] = [];
  const seen = new Map<number, Module>();
  for (const entry of entries) {
    let module = seen.get(entry.module.id);
    if (!module) {
      module = { ...entry.module, businessObjects: [] };
      seen.set(module.id, module);
      modules.push(module);
    }
    let bo = module.businessObjects.find((b) => b.id === entry.businessObject.id);
    if (!bo) {
      bo = { ...entry.businessObject, components: [] };
      module.businessObjects.push(bo);
    }
    bo.components.push(entry.component);
  }
  return modules;
}

/** Where the chosen reach sits in the catalog, so the lists can show it. */
function placeOf(reach: Reach, entries: ComponentPath[]): { module: number; bo: number } | null {
  if (reach.scope === 'global') return null;
  const found =
    reach.scope === 'business_object'
      ? entries.find((e) => e.businessObject.id === reach.businessObjectId)
      : entries.find((e) => e.component.id === reach.componentId);
  return found ? { module: found.module.id, bo: found.businessObject.id } : null;
}

const everything = (): Reach => ({ scope: 'global', componentId: null, businessObjectId: null });

const wholeOf = (bo: BusinessObject): Reach => ({
  scope: 'business_object',
  componentId: null,
  businessObjectId: bo.id,
});

export function ComponentPicker({
  entries,
  value,
  onChange,
  readOnly = false,
}: {
  entries: ComponentPath[];
  value: Reach;
  onChange: (reach: Reach) => void;
  readOnly?: boolean;
}) {
  const catalog = useMemo(() => catalogOf(entries), [entries]);
  const place = placeOf(value, entries);
  const module = catalog.find((m) => m.id === place?.module) ?? null;
  const businessObject = module?.businessObjects.find((b) => b.id === place?.bo) ?? null;

  if (readOnly) {
    const label = reachLabel(value, entries);
    return (
      <div className="form-field full">
        {/* No label element: there is no control here to label, only the
            reach the rule already has. */}
        <div className="cpick-static">
          <span className="dim">This rule is for </span>
          {label ? (
            <>
              <span className="dim">{label.trail}</span>
              <b>{label.name}</b>
            </>
          ) : (
            <span className="dim">nothing the catalog still holds</span>
          )}
        </div>
        <span className="field-hint">A rule stays with what its SQL was verified against.</span>
      </div>
    );
  }

  /** Picking a module means its first business object, so what is chosen is
   *  always a reach and never a half-made one. */
  function pickModule(id: number) {
    if (id === ANY_MODULE) return onChange(everything());
    const picked = catalog.find((m) => m.id === id);
    const first = picked?.businessObjects[0];
    return onChange(first ? wholeOf(first) : everything());
  }

  function pickBusinessObject(id: number) {
    const picked = module?.businessObjects.find((b) => b.id === id);
    if (picked) onChange(wholeOf(picked));
  }

  function pickComponent(id: number) {
    if (!businessObject) return;
    if (id === ANY_MODULE) return onChange(wholeOf(businessObject));
    onChange({ scope: 'component', componentId: id, businessObjectId: null });
  }

  return (
    <>
      <div className="form-field">
        <label htmlFor="r_module">Module</label>
        <select id="r_module" value={module?.id ?? ANY_MODULE} onChange={(e) => pickModule(Number(e.target.value))}>
          <option value={ANY_MODULE}>Any module — every component</option>
          {catalog.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </div>

      <div className="form-field">
        <label htmlFor="r_bo">Business object</label>
        <select
          id="r_bo"
          value={businessObject?.id ?? ''}
          disabled={!module}
          onChange={(e) => pickBusinessObject(Number(e.target.value))}
        >
          {module ? (
            module.businessObjects.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))
          ) : (
            <option value="">All of them</option>
          )}
        </select>
      </div>

      <div className="form-field">
        <label htmlFor="r_component">Component</label>
        <select
          id="r_component"
          value={value.scope === 'component' ? (value.componentId ?? '') : ANY_MODULE}
          disabled={!businessObject}
          onChange={(e) => pickComponent(Number(e.target.value))}
        >
          {businessObject ? (
            <>
              <option value={ANY_MODULE}>{`${ANY_COMPONENT} of ${businessObject.name}`}</option>
              {businessObject.components.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.mandatory ? ' (mandatory)' : ''}
                </option>
              ))}
            </>
          ) : (
            <option value={ANY_MODULE}>All of them</option>
          )}
        </select>
      </div>
    </>
  );
}
