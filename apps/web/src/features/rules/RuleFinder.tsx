/* The line that narrows a set of rules: a search box and the pickers.
 *
 * It lives apart from the library because it is not only the library's.
 * Attaching a rule to a component in a workspace is the same act of finding
 * one - and it was a flat list of checkboxes with no way through it, on the
 * screen where the pool is biggest and the person is least likely to know
 * the name of what they came for.
 *
 * Which pickers are on it is the caller's to say: a dialog that is already
 * standing on one component has no use for the three that walk the catalog
 * down to one, and showing them would offer narrowing that narrows nothing.
 */

import { cx } from '@charlie/ui';
import { type ReactNode, type RefObject } from 'react';

import { type ComponentPath, type Rule, type RuleScope, type RuleSeverity } from '../../api/core';
import { choices, narrowing, narrowPlace, places, type RuleFilters } from './library';

/** A picker the line can carry, named for the question it asks. */
export type FinderField = 'module' | 'object' | 'reach' | 'scope' | 'severity' | 'owner';

/** Every one of them, which is what narrowing the whole library wants. */
const ALL_FIELDS: FinderField[] = ['module', 'object', 'reach', 'scope', 'severity', 'owner'];

/** What the fields are called, where one is cleared on its own. */
const CLEARED: Pick<RuleFilters, 'search' | FinderField> = {
  search: '',
  module: '',
  object: '',
  reach: '',
  scope: '',
  severity: '',
  owner: '',
};

const SCOPES: { id: RuleScope; label: string }[] = [
  { id: 'component', label: 'One component' },
  { id: 'business_object', label: 'A business object' },
  { id: 'module', label: 'A module' },
  { id: 'global', label: 'Any component' },
  { id: 'common', label: 'Built in' },
];

const SEVERITIES: RuleSeverity[] = ['error', 'warning'];

/** One of the line's selects. Its label is on the control rather than beside
 *  it - a screen reader hears "Written by", not whichever of its options
 *  happens to be chosen - and a select that is narrowing something is drawn
 *  as set, so the line says which of them are on at a glance. */
function Narrow({
  id,
  label,
  value,
  onPick,
  children,
}: {
  id: string;
  label: string;
  value: string;
  onPick: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <select
      id={id}
      aria-label={label}
      className={cx('rule-narrow', value && 'is-set')}
      value={value}
      onChange={(e) => onPick(e.target.value)}
    >
      {children}
    </select>
  );
}

export function RuleFinder({
  rules,
  entries,
  filters,
  onFilters,
  fields = ALL_FIELDS,
  className,
  idPrefix = 'rule',
  placeholder = 'Search names, descriptions and SQL…',
  searchBox,
  onClear,
  children,
}: {
  /** The pool the pickers are built from, so none offers an empty answer. */
  rules: Rule[];
  entries: ComponentPath[];
  filters: RuleFilters;
  onFilters: (next: RuleFilters) => void;
  /** Which pickers to show, in the order they are read. */
  fields?: FinderField[];
  className?: string;
  /** Keeps two finders on one screen from sharing an id. */
  idPrefix?: string;
  placeholder?: string;
  searchBox?: RefObject<HTMLInputElement | null>;
  /** Anything the caller does beyond emptying the fields. */
  onClear?: () => void;
  /** What sits at the end of the line, usually a count. */
  children?: ReactNode;
}) {
  const { owners } = choices(rules, entries);
  const { modules, objects, components } = places(rules, entries, filters);
  const set = <K extends keyof RuleFilters>(key: K, value: RuleFilters[K]) => onFilters({ ...filters, [key]: value });
  const has = (field: FinderField) => fields.includes(field);
  /* What this line is narrowing, for its own way out of itself. The search
     counts: it did not before, so the one thing most people put in was the
     one thing with no way out of it but deleting it by hand. A lens, where
     there is one, is not counted - it is a tab, and the way out of a tab is
     another tab. */
  const narrowed = narrowing({ ...filters, status: '', tested: '' }) + (filters.search.trim() ? 1 : 0);

  return (
    <div className={cx('rule-finder', className)}>
      <div className="rule-search">
        <span className="rule-search-icon" aria-hidden="true">
          ⌕
        </span>
        <input
          type="search"
          aria-label="Search rules"
          placeholder={placeholder}
          ref={searchBox}
          value={filters.search}
          onChange={(e) => set('search', e.target.value)}
        />
      </div>
      {/* The catalog, as three questions down its tree rather than one
          picker of every place at once. Each offers only what the ones
          above it leave, and choosing one drops what was chosen below it:
          a component of a module somebody has just left narrows nothing. */}
      {has('module') && (
        <Narrow
          id={`${idPrefix}_module`}
          label="Module"
          value={filters.module}
          onPick={(v) => onFilters(narrowPlace(filters, 'module', v))}
        >
          <option value="">Any module</option>
          {modules.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </Narrow>
      )}
      {has('object') && (
        <Narrow
          id={`${idPrefix}_object`}
          label="Business object"
          value={filters.object}
          onPick={(v) => onFilters(narrowPlace(filters, 'object', v))}
        >
          <option value="">Any business object</option>
          {objects.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </Narrow>
      )}
      {has('reach') && (
        <Narrow
          id={`${idPrefix}_reach`}
          label="Component"
          value={filters.reach}
          onPick={(v) => onFilters(narrowPlace(filters, 'reach', v))}
        >
          <option value="">Any component</option>
          {components.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Narrow>
      )}
      {has('scope') && (
        <Narrow
          id={`${idPrefix}_scope`}
          label="Written for"
          value={filters.scope}
          onPick={(v) => set('scope', v as RuleScope)}
        >
          <option value="">Written for any level</option>
          {SCOPES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </Narrow>
      )}
      {has('severity') && (
        <Narrow
          id={`${idPrefix}_sev`}
          label="Validation type"
          value={filters.severity}
          onPick={(v) => set('severity', v as RuleSeverity)}
        >
          <option value="">Any validation type</option>
          {SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {s === 'error' ? 'Error' : 'Warning'}
            </option>
          ))}
        </Narrow>
      )}
      {has('owner') && (
        <Narrow id={`${idPrefix}_owner`} label="Written by" value={filters.owner} onPick={(v) => set('owner', v)}>
          <option value="">Written by anyone</option>
          {owners.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </Narrow>
      )}
      {narrowed > 0 && (
        <button
          type="button"
          className="rule-finder-clear"
          onClick={() => {
            onClear?.();
            onFilters({ ...filters, ...CLEARED });
          }}
        >
          Clear
        </button>
      )}
      {children}
    </div>
  );
}
