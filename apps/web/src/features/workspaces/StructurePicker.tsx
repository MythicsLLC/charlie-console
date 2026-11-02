/* The HDL structure checkbox tree, shared by the new-workspace wizard and the
 * structure editor so both behave the same (mockup ui/structurePicker.js).
 *
 * A component with no golden template cannot be ticked: its attributes come
 * from that template, so there is nothing for a workspace to load, and the
 * API skips it if it is asked for anyway. Saying so here, on the row, is the
 * difference between "upload the template first" and a workspace that
 * quietly carries one component fewer than somebody chose. */

import { Checkbox, cx, Tag } from '@charlie/ui';

import type { Module } from '../../api/core';
import { checkState, hasTemplate, takeableIds, toggleAll, toggleOne } from './structure';

const NONE: ReadonlySet<number> = new Set();

export function StructurePicker({
  catalog,
  selected,
  onChange,
  highlight,
  already = NONE,
}: {
  catalog: Module[];
  selected: ReadonlySet<number>;
  onChange: (next: Set<number>) => void;
  /** Components not there before, marked as new. */
  highlight?: ReadonlySet<number>;
  /** What the workspace already carries: these stay available even if their
   *  template has since gone from the library. */
  already?: ReadonlySet<number>;
}) {
  return (
    <>
      {catalog.map((module) => {
        // Only what can be taken: ticking "all of Core HR" must not ask for
        // a component the workspace would skip, and "3/4" would be a count
        // nobody could ever complete.
        const ids = module.businessObjects.flatMap((bo) => takeableIds(bo.components, already));
        const state = checkState(ids, selected);
        const chosen = ids.filter((id) => selected.has(id)).length;
        return (
          <div className="pick-group" key={module.id}>
            <div className="pick-head">
              <Checkbox
                aria-label={`All of ${module.name}`}
                checked={state === 'all'}
                indeterminate={state === 'some'}
                disabled={!ids.length}
                onChange={() => onChange(toggleAll(ids, selected))}
              />
              <span>{module.name}</span>
              <span className="count-chip">
                {chosen}/{ids.length}
              </span>
            </div>
            <div className="pick-body">
              {module.businessObjects.map((bo) => {
                const boIds = takeableIds(bo.components, already);
                const boState = checkState(boIds, selected);
                return (
                  <div key={bo.id}>
                    <div className="pick-bo-head">
                      <Checkbox
                        aria-label={`All of ${bo.name}`}
                        checked={boState === 'all'}
                        indeterminate={boState === 'some'}
                        disabled={!boIds.length}
                        onChange={() => onChange(toggleAll(boIds, selected))}
                      />
                      <span>{bo.name}</span>
                    </div>
                    <div className="pick-comps">
                      {bo.components.map((component) => {
                        const ready = hasTemplate(component) || already.has(component.id);
                        return (
                          <label
                            key={component.id}
                            className={cx(
                              'pick-comp',
                              highlight?.has(component.id) && 'is-new',
                              !ready && 'is-unavailable',
                            )}
                            title={
                              ready
                                ? undefined
                                : `${component.name} has no template in the HDL Library — upload its .dat file there first, as that is where its attributes come from`
                            }
                          >
                            <Checkbox
                              checked={selected.has(component.id)}
                              disabled={!ready}
                              onChange={() => onChange(toggleOne(component.id, selected))}
                            />
                            <span>{component.name}</span>
                            {!ready && <Tag>no template</Tag>}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </>
  );
}
