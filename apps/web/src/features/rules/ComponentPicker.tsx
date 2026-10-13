/* Choosing what a rule is written for.
 *
 * Three levels, because most of what an implementation checks is not about
 * one component: a rule can be written for one component, for every component
 * under a business object, or for any component at all. The wider two are
 * written over `staging` - the component being validated, whichever one that
 * is - so what is chosen here decides what the SQL below it can name.
 *
 * The catalog runs to hundreds of components, and a flat list of
 * "Module › Business object › Component" repeats the first two on every line
 * and gives nothing to search. So the hierarchy is the control: type to
 * narrow, pick a business object to cover everything under it, or pick one
 * component.
 *
 * A rule's reach cannot change once the rule exists - its SQL was verified
 * against that reach - so the field is read-only when editing. */

import { cx } from '@charlie/ui';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';

import type { ComponentPath } from '../../api/core';
import { ANY_COMPONENT, reachLabel, same, type Reach } from './reach';

interface Group {
  key: string;
  module: string;
  businessObject: string;
  businessObjectId: number;
  entries: ComponentPath[];
}

type Choice =
  { kind: 'global' } | { kind: 'businessObject'; group: Group } | { kind: 'component'; entry: ComponentPath };

function keyOf(choice: Choice): string {
  if (choice.kind === 'global') return 'global';
  if (choice.kind === 'businessObject') return `bo:${choice.group.businessObjectId}`;
  return `c:${choice.entry.component.id}`;
}

function reachOf(choice: Choice): Reach {
  if (choice.kind === 'global') return { scope: 'global', componentId: null, businessObjectId: null };
  if (choice.kind === 'businessObject') {
    return {
      scope: 'business_object',
      componentId: null,
      businessObjectId: choice.group.businessObjectId,
    };
  }
  return { scope: 'component', componentId: choice.entry.component.id, businessObjectId: null };
}

function hit(haystack: string, terms: string[]): boolean {
  const lowered = haystack.toLowerCase();
  return terms.every((term) => lowered.includes(term));
}

function group(entries: ComponentPath[]): Group[] {
  const groups: Group[] = [];
  const byKey = new Map<string, Group>();
  for (const entry of entries) {
    const key = `${entry.module.id}:${entry.businessObject.id}`;
    let found = byKey.get(key);
    if (!found) {
      found = {
        key,
        module: entry.module.name,
        businessObject: entry.businessObject.name,
        businessObjectId: entry.businessObject.id,
        entries: [],
      };
      byKey.set(key, found);
      groups.push(found);
    }
    found.entries.push(entry);
  }
  return groups;
}

function Line({
  choice,
  at,
  active,
  picked,
  onHover,
  onPick,
  children,
}: {
  choice: Choice;
  at: number;
  active: number;
  picked: boolean;
  onHover: (at: number) => void;
  onPick: (choice: Choice) => void;
  children: ReactNode;
}) {
  return (
    <div
      role="option"
      aria-selected={picked}
      tabIndex={-1}
      ref={(node) => {
        if (node && at === active) node.scrollIntoView({ block: 'nearest' });
      }}
      className={cx(
        'tree-node cpick-item',
        choice.kind !== 'component' && 'cpick-wide',
        picked && 'active',
        at === active && 'is-at',
      )}
      onMouseEnter={() => onHover(at)}
      onClick={() => onPick(choice)}
    >
      {children}
    </div>
  );
}

export function ComponentPicker({
  entries,
  value,
  onChange,
  readOnly = false,
  labelledBy,
}: {
  entries: ComponentPath[];
  value: Reach;
  onChange: (reach: Reach) => void;
  readOnly?: boolean;
  labelledBy: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const listId = useId();

  const chosen = reachLabel(value, entries);
  const terms = useMemo(() => query.toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const groups = useMemo(() => {
    // A business object whose own name matches keeps all of its components,
    // so choosing "any component of Worker" never means choosing it from a
    // list the search has already cut down.
    const kept = entries.filter(
      (e) =>
        hit(`${e.module.name} ${e.businessObject.name}`, terms) ||
        hit(`${e.module.name} ${e.businessObject.name} ${e.component.name}`, terms),
    );
    return group(kept);
  }, [entries, terms]);

  // Every line of the panel, in the order it is drawn: what the arrows walk.
  const choices = useMemo(() => {
    const out: Choice[] = [];
    if (hit(ANY_COMPONENT, terms)) out.push({ kind: 'global' });
    for (const g of groups) {
      out.push({ kind: 'businessObject', group: g });
      for (const entry of g.entries) out.push({ kind: 'component', entry });
    }
    return out;
  }, [groups, terms]);

  const positions = useMemo(() => new Map(choices.map((choice, at) => [keyOf(choice), at])), [choices]);

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    const away = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  function choose(choice: Choice) {
    onChange(reachOf(choice));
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
      if (!choices.length) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((at) => (at + step + choices.length) % choices.length);
      return;
    }
    const picked = choices[active];
    if (event.key === 'Enter' && picked) {
      event.preventDefault();
      choose(picked);
    }
  }

  const line = (choice: Choice, children: ReactNode) => (
    <Line
      key={keyOf(choice)}
      choice={choice}
      at={positions.get(keyOf(choice)) ?? -1}
      active={active}
      picked={same(reachOf(choice), value)}
      onHover={setActive}
      onPick={choose}
    >
      {children}
    </Line>
  );

  if (readOnly) {
    return (
      <div className="cpick-static" aria-labelledby={labelledBy}>
        {chosen ? (
          <>
            <span className="dim">{chosen.trail}</span>
            <b>{chosen.name}</b>
          </>
        ) : (
          <span className="dim">Nothing chosen</span>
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
              <span className="cpick-trail">{chosen.trail}</span>
              {chosen.name}
            </>
          ) : (
            <span className="dim">Choose what this rule is for</span>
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
            aria-label="Search the catalog"
            aria-controls={listId}
            onChange={(e) => {
              setQuery(e.target.value);
              // The highlight walks the filtered list, so it goes back to the
              // top whenever the filter narrows under it.
              setActive(0);
            }}
            onKeyDown={onKeyDown}
          />
          <div className="cpick-list" id={listId} role="listbox" aria-label="What the rule is for">
            {choices.length ? (
              <>
                {choices[0]?.kind === 'global' &&
                  line(
                    choices[0],
                    <>
                      <span className="tree-node-label">{ANY_COMPONENT}</span> <span className="cpick-tag">global</span>
                    </>,
                  )}
                {groups.map((g) => {
                  const header = choices.find((c) => c.kind === 'businessObject' && c.group === g);
                  return (
                    <div
                      className="cpick-group"
                      key={g.key}
                      role="group"
                      aria-label={`${g.module} › ${g.businessObject}`}
                    >
                      <div className="cpick-group-head">
                        <span className="cpick-module">{g.module}</span>
                        <span className="cpick-sep" aria-hidden="true">
                          ›
                        </span>
                        <b>{g.businessObject}</b>
                        <span className="cpick-count">{g.entries.length}</span>
                      </div>
                      {header &&
                        line(header, <span className="tree-node-label">Any component of {g.businessObject}</span>)}
                      {g.entries.map((entry) =>
                        line(
                          { kind: 'component', entry },
                          <>
                            <span className="tree-node-label">{entry.component.name}</span>
                            {/* The space keeps the line's accessible name from
                                running the tag onto the end of the name. */}
                            {entry.component.mandatory && (
                              <>
                                {' '}
                                <span className="cpick-tag">mandatory</span>
                              </>
                            )}
                          </>,
                        ),
                      )}
                    </div>
                  );
                })}
              </>
            ) : (
              <div className="cpick-none">Nothing matches “{query}”.</div>
            )}
          </div>
          <div className="cpick-foot">
            Pick a business object to cover every component under it.
            <span className="dim"> ↑↓ to move, Enter to choose</span>
          </div>
        </div>
      )}
    </div>
  );
}
