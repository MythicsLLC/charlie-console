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

import { Button, cx } from '@charlie/ui';
import { type FormEvent, type ReactNode, type RefObject } from 'react';

import { type ComponentPath, type Rule, type RuleScope, type RuleSeverity } from '../../api/core';
import { choices, narrowing, narrowPlace, places, type RuleFilters } from './library';

/** A picker the line can carry, named for the question it asks. */
export type FinderField = 'module' | 'object' | 'reach' | 'level' | 'severity' | 'owner';

/** Every one of them, which is what narrowing the whole library wants. */
const ALL_FIELDS: FinderField[] = ['module', 'object', 'reach', 'level', 'severity', 'owner'];

/** What the fields are called, where one is cleared on its own. */
const CLEARED: Pick<RuleFilters, 'search' | FinderField> = {
  search: '',
  module: '',
  object: '',
  reach: '',
  level: '',
  severity: '',
  owner: '',
};

const SEVERITIES: RuleSeverity[] = ['error', 'warning'];

/* How wide a rule is written, in the words somebody attaching one would use.
 *
 * "Generic" rather than "global": the word the people using this console use
 * for a check that is nobody's component in particular is generic, and the
 * three wider levels are all generic in that sense - it is the component
 * level that is the specific one.
 *
 * The built-ins are in the list even though nobody files a rule at that
 * level. They are the most generic checks there are - written per component
 * from its own shape - and a picker that could not reach them would be a
 * picker that hid rules rather than narrowing to them. */
const LEVELS: { value: RuleScope; label: string }[] = [
  { value: 'component', label: 'Written for this component' },
  { value: 'business_object', label: 'Generic — business object' },
  { value: 'module', label: 'Generic — module' },
  { value: 'global', label: 'Generic — every component' },
  { value: 'common', label: 'Built in' },
];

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
  clearable,
  onSubmit,
  searchLabel = 'Search',
  busy,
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
  /* What "Clear" does, where emptying the fields is not all of it. Given,
     it is the whole of it: the library's Clear puts the page back on the
     question - empty fields *and* no table - and a line that also emptied
     the fields itself would be two answers to one press, the second of them
     written over a `filters` prop that had already moved. */
  onClear?: () => void;
  /** Whether the way out is offered even with every field empty. For the
   *  library, where "Show all" is a search with nothing narrowed: there is a
   *  table to get out of, and no field whose emptying would do it. */
  clearable?: boolean;
  /* Asking the question, where the question is asked rather than answered
     as it is typed.

     The library is a form: the pickers are filled in and then a button
     runs them, because a library of four hundred rules refiltered on every
     keystroke is four hundred rows laid out between one letter and the
     next, and because "Module: Core HR" on its own is half a question -
     the business object under it is the other half, and narrowing between
     the two showed a table nobody had asked for yet.

     Given, the line becomes a `<form>`: Enter in the search box submits it,
     as Enter in a search box should. Left out - the dialog that attaches a
     rule, where the pool is dozens and the answer is wanted as it is typed -
     the line narrows live and there is no button. */
  onSubmit?: () => void;
  /** What the button says, where "Search" is not the word for it. */
  searchLabel?: string;
  /** The answer is on its way: the button says so rather than looking idle. */
  busy?: boolean;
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

  /* One line, two shapes. A form when there is a question to submit, a plain
     row when the fields narrow as they are typed: the same markup either
     way, so the two cannot drift apart. */
  const Line = onSubmit ? 'form' : 'div';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit?.();
  };

  return (
    <Line
      className={cx('rule-finder', onSubmit && 'rule-finder-form', className)}
      {...(onSubmit ? { onSubmit: submit, role: 'search' as const } : {})}
    >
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
      {/* How wide the rule is written, as against where it is filed. The
          question behind it is "which of these are generic": a check written
          for every component is one somebody will meet again on the next
          one, and one they did not have to write. */}
      {has('level') && (
        <Narrow
          id={`${idPrefix}_level`}
          label="Level"
          value={filters.level}
          onPick={(v) => set('level', v as RuleScope)}
        >
          <option value="">Any level</option>
          {LEVELS.map((l) => (
            <option key={l.value} value={l.value}>
              {l.label}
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
      {/* The question, asked. Last on the line, after the fields it runs,
          and the one control here that is a button rather than a picker. */}
      {onSubmit && (
        <Button type="submit" variant="primary" size="sm" disabled={busy}>
          {searchLabel}
        </Button>
      )}
      {(clearable ?? narrowed > 0) && (
        <button
          type="button"
          className="rule-finder-clear"
          onClick={() => (onClear ? onClear() : onFilters({ ...filters, ...CLEARED }))}
        >
          {/* "Clear filters" rather than "Clear": the bar of ticked rules
              carries a Clear of its own, about the ticks, and two buttons
              reading "Clear" on one screen is two buttons nobody presses. */}
          Clear filters
        </button>
      )}
      {children}
    </Line>
  );
}
