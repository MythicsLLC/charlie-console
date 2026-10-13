/* Choosing the component a rule is written against.
 *
 * The catalog runs to hundreds of components across every module, and a flat
 * list of "Module › Business object › Component" repeats the first two on
 * every line, sorts the whole catalog into one scroll, and gives nothing to
 * search with. This keeps the hierarchy instead: type to narrow, and pick
 * from the components grouped under the business object they belong to.
 *
 * A rule's component cannot change once the rule exists - its SQL is written
 * against that component's table - so the field is read-only when editing. */

import { cx } from '@charlie/ui';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

import type { ComponentPath } from '../../api/core';

interface Group {
  key: string;
  module: string;
  businessObject: string;
  entries: ComponentPath[];
}

/** Every term has to appear somewhere in the path, so "work assign" finds it. */
function hit(entry: ComponentPath, terms: string[]): boolean {
  if (!terms.length) return true;
  const haystack = `${entry.module.name} ${entry.businessObject.name} ${entry.component.name}`.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function group(entries: ComponentPath[]): Group[] {
  const groups: Group[] = [];
  const byKey = new Map<string, Group>();
  for (const entry of entries) {
    const key = `${entry.module.id}:${entry.businessObject.id}`;
    let found = byKey.get(key);
    if (!found) {
      found = { key, module: entry.module.name, businessObject: entry.businessObject.name, entries: [] };
      byKey.set(key, found);
      groups.push(found);
    }
    found.entries.push(entry);
  }
  return groups;
}

export function ComponentPicker({
  entries,
  value,
  onChange,
  readOnly = false,
  labelledBy,
}: {
  entries: ComponentPath[];
  value: number;
  onChange: (componentId: number) => void;
  readOnly?: boolean;
  labelledBy: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const listId = useId();

  const chosen = entries.find((e) => e.component.id === value);
  const terms = useMemo(() => query.toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const shown = useMemo(() => entries.filter((e) => hit(e, terms)), [entries, terms]);
  const groups = useMemo(() => group(shown), [shown]);

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    const away = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  function choose(entry: ComponentPath) {
    onChange(entry.component.id);
    setOpen(false);
    setQuery('');
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'Escape') {
      setOpen(false);
      setQuery('');
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!shown.length) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((at) => (at + step + shown.length) % shown.length);
      return;
    }
    if (event.key === 'Enter' && shown[active]) {
      event.preventDefault();
      choose(shown[active]);
    }
  }

  if (readOnly) {
    return (
      <div className="cpick-static" aria-labelledby={labelledBy}>
        {chosen ? (
          <>
            <span className="dim">
              {chosen.module.name} › {chosen.businessObject.name} ›{' '}
            </span>
            <b>{chosen.component.name}</b>
          </>
        ) : (
          <span className="dim">No component</span>
        )}
      </div>
    );
  }

  return (
    <div className={cx('cpick', open && 'is-open')} ref={box}>
      <button
        type="button"
        className="cpick-field"
        // A button is the trigger, so the combobox role has to be said: the
        // field stands for the list it opens, not for an action.
        role="combobox"
        aria-labelledby={labelledBy}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="cpick-value">
          {chosen ? (
            <>
              <span className="cpick-trail">
                {chosen.module.name} › {chosen.businessObject.name} ›{' '}
              </span>
              {chosen.component.name}
            </>
          ) : (
            <span className="dim">Choose a component</span>
          )}
        </span>
        <span className="cpick-caret" aria-hidden="true">
          ▾
        </span>
      </button>

      {open && (
        <div className="cpick-panel">
          <input
            ref={search}
            className="cpick-search"
            type="search"
            value={query}
            placeholder="Search module, business object or component"
            aria-label="Search components"
            aria-controls={listId}
            onChange={(e) => {
              setQuery(e.target.value);
              // The highlight walks the filtered list, so it goes back to
              // the top whenever the filter narrows under it.
              setActive(0);
            }}
            onKeyDown={onKeyDown}
          />
          <div className="cpick-list" id={listId} role="listbox" aria-label="Components">
            {groups.length ? (
              groups.map((g) => (
                <div className="cpick-group" key={g.key} role="group" aria-label={`${g.module} › ${g.businessObject}`}>
                  <div className="cpick-group-head">
                    <span className="cpick-module">{g.module}</span>
                    <span className="cpick-sep" aria-hidden="true">
                      ›
                    </span>
                    <b>{g.businessObject}</b>
                    <span className="cpick-count">{g.entries.length}</span>
                  </div>
                  {g.entries.map((entry) => {
                    const at = shown.indexOf(entry);
                    const picked = entry.component.id === value;
                    return (
                      <div
                        key={entry.component.id}
                        role="option"
                        aria-selected={picked}
                        tabIndex={-1}
                        ref={(node) => {
                          if (node && at === active) node.scrollIntoView({ block: 'nearest' });
                        }}
                        className={cx('tree-node cpick-item', picked && 'active', at === active && 'is-at')}
                        onMouseEnter={() => setActive(at)}
                        onClick={() => choose(entry)}
                      >
                        <span className="tree-node-label">{entry.component.name}</span>
                        {entry.component.mandatory && <span className="cpick-tag">mandatory</span>}
                      </div>
                    );
                  })}
                </div>
              ))
            ) : (
              <div className="cpick-none">Nothing matches “{query}”.</div>
            )}
          </div>
          <div className="cpick-foot">
            {shown.length === entries.length
              ? `${entries.length} components`
              : `${shown.length} of ${entries.length} components`}
            <span className="dim"> · ↑↓ to move, Enter to choose</span>
          </div>
        </div>
      )}
    </div>
  );
}
