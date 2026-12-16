/* The Rule Library: every rule there is, across the page.
 *
 * It was a 440px column beside a panel, and the shape was the problem. A
 * rule needs width - it is a name, a description, a query, its bind
 * variables and its history - and so does a library of four hundred, which
 * is seven facts about each of them. Neither got it. The column held a
 * two-line card and a drag handle; the panel beside it held the library's
 * overview until somebody picked a rule, and then held the rule, and the
 * overview - the only sight of what was waiting on anybody - was gone for
 * the rest of the session.
 *
 * So neither half exists now. The library is the page, and the rule is the
 * page, and you go between them. What that bought:
 *
 *   - The library is a table. Seven columns somebody can read down - which
 *     rules has nobody tested, what is this component carrying, what changed
 *     this week - and sort by, instead of seven facts stacked in a card.
 *   - The overview is not a screen. It is the row of lenses over the table,
 *     which is on the page whether or not a rule is open.
 *   - The rule gets the whole width when it is open.
 *   - The pane went with the split: no fold, no rail, no peek, no handle to
 *     drag, and no second layout for a narrow window, because one column of
 *     full-width rows is already what a narrow window wants.
 *
 * The table is a real `<table>` with a `role="grid"` on it: one tab stop,
 * the arrows walking the selection through `aria-activedescendant`, Space
 * ticking the row the arrows reached, and the Menu key opening the row's
 * own menu - as the list had, because none of that was the problem.
 */

import { Button, Checkbox, ContextMenu, cx, EmptyNote, Tag, type MenuEntry } from '@charlie/ui';
import { useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';

import type { Me } from '../../api/auth';
import { rulesExportName, type ComponentPath, type Rule, type RuleScope, type RuleSeverity } from '../../api/core';
import { plural, relTime } from '../../lib/format';
import {
  canApprove,
  canClone,
  canExport,
  canManage,
  choices,
  pickedFor,
  asking,
  narrowing,
  narrowPlace,
  NO_FILTERS,
  places,
  pickShown,
  shownPicks,
  sortStart,
  STATE,
  stepped,
  togglePick,
  writtenFor,
  type RuleFilters,
  type RuleOrder,
  type RuleSortKey,
} from './library';
import { lenses, lensOf, NO_LIFECYCLE, type Lens } from './lenses';

/* What a row offers on a right-click, and who it asks to do it.
 *
 * The same five things the rule's own page offers in its footer, on the
 * row, so acting on a rule does not mean opening it, reading it and finding
 * the button. Each one is handed the rule of the row it was chosen on, not
 * the selected one: a right-click is about what is under the pointer. */
export interface RuleRowActions {
  /** Open the rule at its SQL. */
  onViewSql: (rule: Rule) => void;
  onTest: (rule: Rule) => void;
  onClone: (rule: Rule) => void;
  /** Download this one rule as a file, without ticking anything. */
  onExport: (rule: Rule) => void;
  /** The same rule as the text of that file, for a browser that will not
   *  take a download. */
  onCopyFile: (rule: Rule) => void;
  onEdit: (rule: Rule) => void;
  onDelete: (rule: Rule) => void;
}

/** The menu for one row. What a rule may have done to it is `library`'s to
 *  say, so this and the rule's own footer cannot drift apart: a built-in
 *  rule has nothing to edit, delete or copy, and a stranger's approved rule
 *  can still be read, tested and copied. */
function rowMenu(rule: Rule, me: Me, on: RuleRowActions): MenuEntry[] {
  const own = canManage(me, rule);
  const menu: MenuEntry[] = [
    { label: 'View SQL', icon: '▤', onSelect: () => on.onViewSql(rule) },
    { label: 'Run test', icon: '▷', onSelect: () => on.onTest(rule) },
  ];
  if (canClone(rule)) menu.push({ label: 'Clone', icon: '⧉', onSelect: () => on.onClone(rule) });
  // One rule to a file, for the common case: somebody reading a rule who
  // wants that rule, rather than a ticked set of them.
  if (canExport(rule)) {
    menu.push({ label: 'Export', icon: '⭳', onSelect: () => on.onExport(rule) });
    // Beside it, because a managed browser can refuse the download and the
    // rule is then stuck here with no way out.
    menu.push({ label: 'Copy as JSON', icon: '⧉', onSelect: () => on.onCopyFile(rule) });
  }
  if (own) {
    menu.push({ label: 'Edit', icon: '✎', onSelect: () => on.onEdit(rule) });
    // Last, and behind a rule: it is the one of the five that cannot be
    // undone, and the one a slipped click must not land on.
    menu.push('separator', { label: 'Delete', icon: '✕', danger: true, onSelect: () => on.onDelete(rule) });
  }
  return menu;
}

const SCOPES: { id: RuleScope; label: string }[] = [
  { id: 'component', label: 'One component' },
  { id: 'business_object', label: 'A business object' },
  { id: 'module', label: 'A module' },
  { id: 'global', label: 'Any component' },
  { id: 'common', label: 'Built in' },
];

const SEVERITIES: RuleSeverity[] = ['error', 'warning'];

/** One of the two things a tickful of rules can have done to it.
 *
 *  The count is the promise: "Approve 1" of three picked approves one. With
 *  none of them up for it the button stays, greyed, with its `why` - the
 *  title sits on the wrapper because a disabled button shows no tooltip of
 *  its own, and the reason is the whole point of the greyed state. */
function PickedAction({
  label,
  count,
  why,
  danger,
  onRun,
}: {
  label: string;
  count: number;
  why: string;
  danger?: boolean;
  onRun: () => void;
}) {
  return (
    <span className={cx('rule-picked-why', danger && 'rule-picked-danger')} title={why}>
      <Button size="sm" variant={danger ? 'danger' : 'default'} disabled={count === 0} onClick={onRun}>
        {count ? `${label} ${count}` : label}
      </Button>
    </span>
  );
}

/** One way to narrow the table: a select whose "any" option names the field,
 *  so no label has to stand over it. The label is still the accessible name
 *  — a screen reader hears "Written by", not whichever of its options happens
 *  to be chosen — and a select that is narrowing something is drawn as set,
 *  so the line says which of them are on at a glance. */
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

/** A column heading that sorts. The arrow is on the column doing the
 *  sorting and nowhere else, and `aria-sort` says the same thing to a screen
 *  reader - a heading that is a button with no state is a heading that
 *  silently reorders the table under somebody. */
function SortHead({
  by,
  order,
  onOrder,
  className,
  children,
}: {
  by: RuleSortKey;
  order: RuleOrder;
  onOrder: (next: RuleOrder) => void;
  className?: string;
  children: ReactNode;
}) {
  const on = order.by === by;
  return (
    <th scope="col" className={className} aria-sort={on ? (order.desc ? 'descending' : 'ascending') : 'none'}>
      <button
        type="button"
        className={cx('rule-sort', on && 'is-on')}
        // Clicking the column that is already sorting turns it round;
        // clicking another starts it the way that column is usually wanted.
        onClick={() => onOrder(on ? { by, desc: !order.desc } : { by, desc: sortStart(by) })}
      >
        {children}
        <span className="rule-sort-mark" aria-hidden="true">
          {on ? (order.desc ? '↓' : '↑') : ''}
        </span>
      </button>
    </th>
  );
}

export function RuleTable({
  rules,
  shown,
  entries,
  selected,
  onSelect,
  onOpen,
  filters,
  onFilters,
  order,
  onOrder,
  showAll,
  onShowAll,
  onNew,
  picked,
  onPicked,
  exportHref,
  onCopyPicked,
  onApprovePicked,
  onDeletePicked,
  me,
  actions,
  searchBox,
}: {
  /** Every rule there is, for the lenses' counts and the pickers' choices. */
  rules: Rule[];
  /** The ones the lens, the finder and the order leave, in that order. */
  shown: Rule[];
  entries: ComponentPath[];
  /** The row the keyboard is standing on. Highlighted, not opened: walking
   *  a table of four hundred rules must not fetch four hundred rules' worth
   *  of history on the way past. */
  selected: number | null;
  onSelect: (id: number) => void;
  /** Open this rule, which takes the page. A click on a row, Enter on the
   *  row the arrows reached, or "View SQL" from its menu. */
  onOpen: (id: number) => void;
  filters: RuleFilters;
  onFilters: (next: RuleFilters) => void;
  order: RuleOrder;
  onOrder: (next: RuleOrder) => void;
  /* Somebody has asked for the whole library anyway. Held apart from the
     filters because it is not one: it narrows nothing, it is the answer to
     "and if I do want all three hundred of them". */
  showAll: boolean;
  onShowAll: (next: boolean) => void;
  onNew: () => void;
  /* Which rules are ticked for export, and the link that takes them.
   *
   * A tick is not the selection: one rule is selected - the one that opens -
   * and any number are picked, which means "this one goes in the file" and
   * nothing more. Held by the page, because the page is what refetches the
   * library and what the file is asked for from. */
  picked: ReadonlySet<number>;
  onPicked: (next: Set<number>) => void;
  /** Where the picked rules are downloaded from. */
  exportHref: string;
  /** The picked rules as the text of the file, for a browser that will not
   *  take a download. */
  onCopyPicked: () => void;
  /* The other two things a tickful of rules is for. Each is handed the
   * rules it would really act on, worked out here so the button and what
   * happens next cannot disagree about which ones they are. */
  onApprovePicked: (rules: Rule[]) => void;
  onDeletePicked: (rules: Rule[]) => void;
  /** Who is reading: what a row may offer depends on it. */
  me: Me;
  /** What a row's right-click menu does. */
  actions: RuleRowActions;
  /** The page's handle on the search box, for the key that focuses it. */
  searchBox?: RefObject<HTMLInputElement | null>;
}) {
  const body = useRef<HTMLTableSectionElement>(null);
  const { owners } = choices(rules, entries);
  const { modules, objects, components } = places(rules, entries, filters);
  const lens = lensOf(filters);
  const tabs = lenses(rules, entries, me, filters);
  // How the tick above the table reads, and how many rules a file would
  // hold. Built-in rules are not counted in either: there is no rule text to
  // carry (`library.canExport`), so they are offered no tick at all.
  const ticks = shownPicks(picked, shown);
  const takeable = shown.some(canExport);
  // Of the ticked rules, the ones this account could really approve or
  // delete. Counted over the whole library and not over `shown`: narrowing
  // the table afterwards does not untick anything, and the bar says how many
  // are ticked, not how many are in front of you.
  const approvable = pickedFor(picked, rules, (rule) => canApprove(me, rule));
  const removable = pickedFor(picked, rules, (rule) => canManage(me, rule));
  const set = <K extends keyof RuleFilters>(key: K, value: RuleFilters[K]) => onFilters({ ...filters, [key]: value });
  /* What the finder - as against the lens - is narrowing, for the line's
     own way out of itself. The search counts: it did not before, so the
     one thing most people put in was the one thing with no way out of it
     but deleting it by hand. The lens is still not counted - it is a tab,
     and the way out of a tab is another tab. */
  const narrowed = narrowing({ ...filters, ...NO_LIFECYCLE }) + (filters.search.trim() ? 1 : 0);
  /* Whether there is a question on the page to answer. Until there is, the
     library is not shown at all: three hundred rules on arrival are three
     hundred rules nobody asked for, and the one somebody wants is found by
     asking, not by scrolling. */
  const asked = showAll || asking(filters);

  /** The row menu without a mouse: the Menu key, or Shift+F10 on a keyboard
   *  that has no Menu key. The rows are not focusable - the table is, and it
   *  is the table that holds the selection - so there is nothing for the
   *  browser to aim a menu at, and the selected row is sent the same event a
   *  right-click on it would have sent, at the spot a pointer would be. */
  function menuKey(event: ReactKeyboardEvent<HTMLElement>) {
    if (selected === null) return;
    const row = body.current?.querySelector<HTMLElement>(`[data-rule="${selected}"]`);
    if (!row) return;
    event.preventDefault();
    const box = row.getBoundingClientRect();
    row.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: Math.round(box.left + 24),
        clientY: Math.round(box.top + box.height / 2),
      }),
    );
  }

  /** The arrows walk the table, Home and End jump it: a grid's own keys.
   *  Space ticks the row it has reached, which is the one key the ticks
   *  need - they are deliberately not in the tab order. */
  function keyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) return menuKey(event);
    if (event.key === ' ') {
      const here = shown.find((r) => r.id === selected);
      if (!here || !canExport(here)) return;
      // Before anything else: Space in a scroll container is a page down.
      event.preventDefault();
      return onPicked(togglePick(picked, here.id));
    }
    if (event.key === 'Enter' && selected !== null) {
      event.preventDefault();
      return onOpen(selected);
    }
    const by = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    const to =
      by !== 0
        ? stepped(shown, selected, by)
        : event.key === 'Home'
          ? (shown[0]?.id ?? null)
          : event.key === 'End'
            ? (shown[shown.length - 1]?.id ?? null)
            : null;
    if (to === null) return;
    event.preventDefault();
    // Moving the selection is reading, not opening: the arrows walk the
    // table and Enter is what opens the rule they stopped on.
    onSelect(to);
    body.current?.querySelector<HTMLElement>(`[data-rule="${to}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  return (
    <section className={cx('rule-library', !asked && 'is-resting')} aria-label="Rules">
      {/* How the library stands, and the way through it, in one row. Each
          lens owns the two fields that say where a rule is in its life and
          leaves the finder's four alone, so a lens and a search compose
          rather than cancel. */}
      <div className="rule-lenses" role="tablist" aria-label="Which rules">
        {tabs.map((l) => (
          <LensTab
            key={l.id}
            lens={l}
            // Nothing is standing until something has been asked: "All"
            // selected over an empty page would be the page saying it is
            // showing everything while it shows nothing.
            on={asked && l.id === lens}
            onPick={() => {
              // "All" narrows by nothing, so it is the one lens that has to
              // say out loud that it wants the whole library.
              onShowAll(l.id === 'all');
              onFilters({ ...filters, ...l.patch });
            }}
          />
        ))}
      </div>

      {/* What a rule is about, as against where it is in its life: the search
          and the four pickers, on one line that is always there. They were
          six fields behind a "Filters" button, stacked two to a row, which
          put 370px of chrome between somebody and the rules on the one
          screen where they had gone looking for a rule. */}
      <div className="rule-finder">
        <div className="rule-search">
          <span className="rule-search-icon" aria-hidden="true">
            ⌕
          </span>
          <input
            type="search"
            aria-label="Search rules"
            placeholder="Search names, descriptions and SQL…"
            ref={searchBox}
            value={filters.search}
            onChange={(e) => set('search', e.target.value)}
          />
        </div>
        {/* The catalog, as three questions down its tree rather than one
            picker of every place at once. Each offers only what the ones
            above it leave, and choosing one drops what was chosen below it:
            a component of a module somebody has just left narrows nothing. */}
        <Narrow
          id="rule_module"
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
        <Narrow
          id="rule_object"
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
        <Narrow
          id="rule_reach"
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
        <Narrow id="rule_scope" label="Written for" value={filters.scope} onPick={(v) => set('scope', v as RuleScope)}>
          <option value="">Written for any level</option>
          {SCOPES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </Narrow>
        <Narrow
          id="rule_sev"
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
        <Narrow id="rule_owner" label="Written by" value={filters.owner} onPick={(v) => set('owner', v)}>
          <option value="">Written by anyone</option>
          {owners.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </Narrow>
        {narrowed > 0 && (
          <button
            type="button"
            className="rule-finder-clear"
            onClick={() => {
              onShowAll(false);
              onFilters({
                ...NO_FILTERS,
                ...filters,
                ...{ search: '', module: '', object: '', reach: '', scope: '', severity: '', owner: '' },
              });
            }}
          >
            Clear
          </button>
        )}
        <span className="rule-finder-count">
          {!asked
            ? `${plural(rules.length, 'rule')} in the library`
            : shown.length === rules.length
              ? plural(rules.length, 'rule')
              : `${shown.length} of ${plural(rules.length, 'rule')}`}
        </span>
      </div>

      {!asked ? (
        /* The page at rest, which is where it opens. It is not empty: the
           lenses above it carry their counts, so what is waiting on
           somebody is on screen before they have typed anything - and the
           one thing a wall of three hundred rules was good for is the one
           thing kept. */
        <div className="rule-rest">
          <p className="rule-rest-say">Search the library, or narrow it above.</p>
          <p className="rule-rest-how">
            Names, descriptions and SQL are all searched, so “the rule that reads ref_lookup” is a question this page
            can answer.
          </p>
          {rules.length > 0 && (
            <Button
              onClick={() => {
                onShowAll(true);
                onFilters({ ...filters, ...NO_LIFECYCLE });
              }}
            >
              Show all {plural(rules.length, 'rule')}
            </Button>
          )}
          {rules.length === 0 && (
            <Button variant="primary" onClick={onNew}>
              + New rule
            </Button>
          )}
        </div>
      ) : shown.length === 0 ? (
        <div className="rule-empty">
          {/* Nothing matched, which is a different thing from nothing being
              there: the way out of a search that found nothing is the search,
              not a new rule. */}
          <EmptyNote
            action={
              rules.length ? (
                <Button
                  onClick={() => {
                    onShowAll(false);
                    onFilters(NO_FILTERS);
                  }}
                >
                  Clear search and filters
                </Button>
              ) : (
                <Button variant="primary" onClick={onNew}>
                  + New rule
                </Button>
              )
            }
          >
            {rules.length ? 'No rule matches that.' : 'No rules yet.'}
          </EmptyNote>
        </div>
      ) : (
        <div className="rule-grid-wrap">
          <table
            className="rule-grid"
            role="grid"
            aria-label="Rules"
            aria-activedescendant={selected === null ? undefined : `rule-row-${selected}`}
            tabIndex={0}
            onKeyDown={keyDown}
          >
            <thead>
              <tr>
                <th scope="col" className="rule-col-tick">
                  {/* The tick that picks the lot. "The lot" is what is shown,
                      not the library: a lens and a search are somebody
                      narrowing to the rules they mean, and a tick that
                      quietly reached past them into the other four hundred
                      would be the wrong tick. */}
                  {takeable && (
                    <Checkbox
                      className="rule-pick rule-pick-all"
                      aria-label={ticks.all ? 'Clear the picked rules' : 'Pick every rule shown'}
                      title={ticks.all ? 'Clear the picked rules' : 'Pick every rule shown'}
                      checked={ticks.all}
                      indeterminate={!ticks.all && ticks.some}
                      onChange={(e) => onPicked(pickShown(picked, shown, e.target.checked))}
                    />
                  )}
                </th>
                <SortHead by="name" order={order} onOrder={onOrder} className="rule-grid-name">
                  Rule
                </SortHead>
                <SortHead by="where" order={order} onOrder={onOrder} className="rule-col-where">
                  Written for
                </SortHead>
                <SortHead by="state" order={order} onOrder={onOrder} className="rule-col-state">
                  State
                </SortHead>
                <th scope="col" className="rule-col-type">
                  Type
                </th>
                <SortHead by="tested" order={order} onOrder={onOrder} className="rule-col-tested">
                  Last tested
                </SortHead>
                <SortHead by="usage" order={order} onOrder={onOrder} className="rule-col-usage">
                  Used in
                </SortHead>
              </tr>
            </thead>
            <tbody ref={body}>
              {shown.map((rule) => (
                <RuleRow
                  key={rule.id}
                  rule={rule}
                  where={writtenFor(rule, entries)}
                  chosen={rule.id === selected}
                  picked={picked.has(rule.id)}
                  anyPicked={picked.size > 0}
                  onPick={() => onPicked(togglePick(picked, rule.id))}
                  onOpen={() => onOpen(rule.id)}
                  menu={rowMenu(rule, me, actions)}
                  // Back to the table, not to the row: the row is what is
                  // selected, the table is what the arrows are typed into.
                  onMenuClosed={() => (body.current?.closest('table') as HTMLElement | null)?.focus()}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* What is picked, and the four things to do with it. Only while
          something is: a bar that is always there is a bar nobody reads.
          Across the page, so the five of them are one line. */}
      {picked.size > 0 && (
        <div className="rule-picked" role="status">
          <span className="rule-picked-count">{plural(picked.size, 'rule')} picked</span>
          <Button size="sm" onClick={() => onPicked(new Set())}>
            Clear
          </Button>
          <span className="rule-picked-gap" />
          {/* A link, so the browser downloads it with the session cookie and
              nothing here has to hold a file. */}
          <a className="btn btn-sm btn-primary" href={exportHref} download={rulesExportName(picked.size)}>
            Export {picked.size === 1 ? 'rule' : `${picked.size} rules`}
          </a>
          {/* Always here while anything is ticked, and greyed when this
              account cannot do it to any of them: a button that disappeared
              would read as a console that cannot approve rules at all, which
              is what somebody with three approved rules ticked would
              conclude. The title says which of the picked it would act on,
              and why the rest are out. */}
          <PickedAction
            label="Approve"
            count={approvable.length}
            why={
              me.role !== 'admin'
                ? 'Only an administrator can approve rules'
                : approvable.length === 0
                  ? 'None of the picked rules is waiting for approval'
                  : approvable.length === picked.size
                    ? 'Approve the picked rules'
                    : `Of the ${picked.size} picked, ${approvable.length} ${
                        approvable.length === 1 ? 'is' : 'are'
                      } waiting for approval`
            }
            onRun={() => onApprovePicked(approvable)}
          />
          {/* The same file by the other road, for a browser whose download
              manager refuses it: the page asks for the bytes and puts them on
              the clipboard, which no download policy is between. */}
          <Button size="sm" onClick={onCopyPicked} title="Copy the file's text, to paste into a .json file">
            Copy
          </Button>
          <PickedAction
            label="Delete"
            count={removable.length}
            danger
            why={
              removable.length === 0
                ? 'None of the picked rules is yours to delete'
                : removable.length === picked.size
                  ? 'Delete the picked rules'
                  : `Of the ${picked.size} picked, ${removable.length} ${
                      removable.length === 1 ? 'is' : 'are'
                    } yours to delete`
            }
            onRun={() => onDeletePicked(removable)}
          />
        </div>
      )}
    </section>
  );
}

/** One lens, as a tab: a dot in its own colour, what it counts, and how
 *  many. A count of none is still a tab - it is the answer "none", which on
 *  "Needs approval" is the answer somebody wanted. */
function LensTab({ lens, on, onPick }: { lens: Lens; on: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      title={lens.note}
      className={cx('rule-lens', on && 'is-on', lens.count === 0 && 'is-none')}
      onClick={onPick}
    >
      {lens.tone && <span className={cx('rule-dot', lens.tone)} aria-hidden="true" />}
      {/* The space is real, not the flex gap: a gap is drawn and not read,
          and without it the tab is announced as "Needs approval5". */}
      {lens.label} <span className="rule-lens-n">{lens.count}</span>
    </button>
  );
}

function RuleRow({
  rule,
  where,
  chosen,
  picked,
  anyPicked,
  onPick,
  onOpen,
  menu,
  onMenuClosed,
}: {
  rule: Rule;
  where: string;
  chosen: boolean;
  /** Ticked for export. Nothing to do with being selected: this row may be
   *  ticked while another is the one the arrows are standing on. */
  picked: boolean;
  anyPicked: boolean;
  onPick: () => void;
  onOpen: () => void;
  menu: MenuEntry[];
  onMenuClosed: () => void;
}) {
  const state = STATE[rule.status];
  return (
    /* The row's own menu, on the row rather than on a button in it: the
       table is read down its names, and a row of five controls per rule is
       what the library looked like two designs ago. */
    <ContextMenu label={`${rule.name} — what to do with it`} actions={menu} onClosed={onMenuClosed}>
      <tr
        id={`rule-row-${rule.id}`}
        data-rule={rule.id}
        aria-selected={chosen}
        className={cx('rule-row', chosen && 'is-selected', picked && 'is-picked')}
        onClick={onOpen}
      >
        <td className="rule-col-tick">
          {/* A built-in rule has no text to carry, so it is offered no tick -
              and takes the width of one in nothing, because the column is the
              table's. */}
          {canExport(rule) && (
            <Checkbox
              className={cx('rule-pick', anyPicked && 'is-shown')}
              aria-label={`Pick ${rule.name} to export`}
              checked={picked}
              // Out of the tab order on purpose: four hundred rules would
              // otherwise be four hundred tab stops. The table is the one
              // stop, and Space on the selected row is what ticks it.
              tabIndex={-1}
              onClick={(e) => e.stopPropagation()}
              onChange={onPick}
            />
          )}
        </td>
        <td>
          <div className="rule-row-name">{rule.name}</div>
          <div className="rule-row-desc">{rule.description || 'No description'}</div>
        </td>
        <td className="rule-col-where">
          {where || <span className="dim">Every component</span>}
          {rule.scope === 'common' && <Tag>built in</Tag>}
        </td>
        <td className="rule-col-state">
          {/* Never the colour alone: the dot's own meaning, in the word for
              it, in a column of its own down the table. */}
          <span className={cx('rule-dot', state.tone)} aria-hidden="true" />
          <span className={cx('rule-state', state.tone)}>{state.label}</span>
        </td>
        <td className="rule-col-type">
          {rule.severity === 'warning' ? (
            <span className="rule-sev is-warning">Warning</span>
          ) : (
            <span className="rule-sev">Error</span>
          )}
        </td>
        <td className="rule-col-tested">
          {rule.testedAt ? (
            <span title={`${rule.testedAt}${rule.testedBy ? ` by ${rule.testedBy}` : ''}`}>
              {relTime(rule.testedAt)}
            </span>
          ) : (
            /* The one fact on the row somebody comes looking for, so it is
               the one that is said rather than left blank. */
            <span className="rule-never">Never</span>
          )}
        </td>
        <td className="rule-col-usage">
          {rule.usage > 0 ? plural(rule.usage, 'workspace') : <span className="dim">—</span>}
        </td>
      </tr>
    </ContextMenu>
  );
}
