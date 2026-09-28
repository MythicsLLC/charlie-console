/* The HDL structure checkbox tree, shared by the new-workspace wizard and the
 * structure editor so both behave the same (mockup ui/structurePicker.js). */

import { Checkbox, cx } from '@charlie/ui';

import type { Module } from '../../api/core';
import { checkState, moduleIds, toggleAll, toggleOne } from './structure';

export function StructurePicker({
  catalog,
  selected,
  onChange,
  highlight,
}: {
  catalog: Module[];
  selected: ReadonlySet<number>;
  onChange: (next: Set<number>) => void;
  /** Components not there before, marked as new. */
  highlight?: ReadonlySet<number>;
}) {
  return (
    <>
      {catalog.map((module) => {
        const ids = moduleIds(module);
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
                const boIds = bo.components.map((c) => c.id);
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
                      {bo.components.map((component) => (
                        <label key={component.id} className={cx('pick-comp', highlight?.has(component.id) && 'is-new')}>
                          <Checkbox
                            checked={selected.has(component.id)}
                            onChange={() => onChange(toggleOne(component.id, selected))}
                          />
                          <span>{component.name}</span>
                        </label>
                      ))}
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
