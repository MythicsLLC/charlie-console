/* The left half of the Rule Library: what there is, and how to find it.
 *
 * The library was a list of rules the full width of the page, each one four
 * lines of meta and a row of seven buttons, so reading one meant reading all
 * of it and acting on one meant finding its buttons among everybody else's.
 * It is a list of names here, with the rule itself beside it.
 *
 * The list is a listbox: one of its rows is selected, the arrows move the
 * selection, and what a screen reader reads out is the row, not a button
 * that happens to look like one. */

import { Button, Checkbox, ContextMenu, cx, EmptyNote, IconButton, type MenuEntry } from '@charlie/ui';
import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';

import type { Me } from '../../api/auth';
import {
  rulesExportName,
  type ComponentPath,
  type Rule,
  type RuleScope,
  type RuleSeverity,
  type RuleStatus,
} from '../../api/core';
import { cssVar } from '../../lib/css';
import { RailDock } from '../../lib/RailDock';
import { plural } from '../../lib/format';
import { type Pane } from '../../lib/usePane';
import {
  canApprove,
  canClone,
  canExport,
  canManage,
  choices,
  pickedFor,
  narrowing,
  NO_FILTERS,
  pickShown,
  shownPicks,
  STATE,
  stepped,
  togglePick,
  writtenFor,
  type RuleFilters,
} from './library';

/* What a row offers on a right-click, and who it asks to do it.
 *
 * The same five things the rule's own panel offers in its footer, on the
 * row, so acting on a rule does not mean selecting it, reading it and
 * finding the button - which is what it meant when the list was the only
 * thing on the page. Each one is handed the rule of the row it was chosen
 * on, not the selected one: a right-click is about what is under the
 * pointer. */
export interface RuleRowActions {
  /** Select the rule and open it at its SQL. */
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
 *  say, so this and the panel's footer cannot drift apart: a built-in rule
 *  has nothing to edit, delete or copy, and a stranger's approved rule can
 *  still be read, tested and copied. */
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

/** One of the six ways to narrow the list: a select whose "any" option names
 *  the field, so no label has to stand over it. The label is still the
 *  accessible name — a screen reader hears "Status", not whichever of its
 *  options happens to be chosen — and a select that is narrowing something is
 *  drawn as set, so the row says which of the six are on at a glance. */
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

const STATUSES: RuleStatus[] = ['draft', 'configured', 'approved'];
const SEVERITIES: RuleSeverity[] = ['error', 'warning'];

export function RuleList({
  pane,
  split = true,
  rules,
  shown,
  entries,
  selected,
  onSelect,
  filters,
  onFilters,
  filtersOpen,
  onFiltersOpen,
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
  pane: Pane;
  /** Whether there is anything beside this list. On a screen too narrow to
   *  hold the list and a rule at once the list is the page, and both of the
   *  things this pane can do are about sharing a row: folding it would leave
   *  a 44px rail where the page should be, and dragging its edge would move
   *  an edge that is the page's. The fold is remembered and ignored until
   *  there is something to fold it out of the way of. */
  split?: boolean;
  /** Every rule there is, for the filter panel's own choices. */
  rules: Rule[];
  /** The ones the search and the filters leave. */
  shown: Rule[];
  entries: ComponentPath[];
  selected: number | null;
  onSelect: (id: number) => void;
  filters: RuleFilters;
  onFilters: (next: RuleFilters) => void;
  filtersOpen: boolean;
  onFiltersOpen: (open: boolean) => void;
  onNew: () => void;
  /* Which rules are ticked for export, and the link that takes them.
   *
   * A tick is not the selection: one rule is selected - the one the panel
   * shows - and any number are picked, which means "this one goes in the
   * file" and nothing more. Held by the page, because the page is what
   * refetches the library and what the file is asked for from.
   */
  picked: ReadonlySet<number>;
  onPicked: (next: Set<number>) => void;
  /** Where the picked rules are downloaded from. */
  exportHref: string;
  /** The picked rules as the text of the file, for a browser that will not
   *  take a download. */
  onCopyPicked: () => void;
  /* The other two things a tickful of rules is for. Each is handed the
   * rules it would really act on, worked out here so the button and what
   * happens next cannot disagree about which ones they are - and so a button
   * that would act on none of them is not there at all. */
  onApprovePicked: (rules: Rule[]) => void;
  onDeletePicked: (rules: Rule[]) => void;
  /** Who is reading: what a row may offer depends on it. */
  me: Me;
  /** What a row's right-click menu does. */
  actions: RuleRowActions;
  /** The page's handle on the search box, for the key that focuses it. */
  searchBox?: RefObject<HTMLInputElement | null>;
}) {
  const list = useRef<HTMLDivElement>(null);
  // Folded, dragged and remembered by the same thing the workspace's HDL
  // structure pane is (`lib/usePane`): a grip on the edge the two panels
  // share, a double-click back to where it started, the arrows for a
  // keyboard, and both remembered in this browser. The pane itself is the
  // page's (`useRulePane`), because the page has to be able to unfold it.
  const folded = pane.collapsed && split;
  // Folded, the rail opens the list again on hover and closes it when the
  // pointer leaves: a look at the library without giving up the width, and
  // without the click-to-open, read, click-to-close that folding it cost
  // before. A peek is drawn over the rule beside it rather than beside it,
  // so nothing moves under the pointer on the way in or out.
  const [peeking, setPeeking] = useState(false);
  const peek = folded && peeking;
  const { reaches, owners } = choices(rules, entries);
  const narrowed = narrowing(filters);
  // How the tick above the list reads, and how many rules a file would hold.
  // Built-in rules are not counted in either: there is no rule text to carry
  // (`library.canExport`), so they are offered no tick at all.
  const ticks = shownPicks(picked, shown);
  const takeable = shown.some(canExport);
  // Of the ticked rules, the ones this account could really approve or
  // delete. Counted over the whole library and not over `shown`: narrowing
  // the list afterwards does not untick anything, and the bar says how many
  // are ticked, not how many are in front of you.
  const approvable = pickedFor(picked, rules, (rule) => canApprove(me, rule));
  const removable = pickedFor(picked, rules, (rule) => canManage(me, rule));
  const set = <K extends keyof RuleFilters>(key: K, value: RuleFilters[K]) => onFilters({ ...filters, [key]: value });

  /** The row menu without a mouse: the Menu key, or Shift+F10 on a keyboard
   *  that has no Menu key. The rows are not focusable - the list is, and it
   *  is the list that holds the selection - so there is nothing for the
   *  browser to aim a menu at, and the selected row is sent the same event a
   *  right-click on it would have sent, at the spot a pointer would be. */
  function menuKey(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (selected === null) return;
    const row = list.current?.querySelector<HTMLElement>(`[data-rule="${selected}"]`);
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

  /** The arrows walk the list, Home and End jump it: a listbox's own keys.
   *  Space ticks the row it has reached, which is the one key the ticks
   *  need - they are deliberately not in the tab order. */
  function keyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) return menuKey(event);
    if (event.key === ' ') {
      const here = shown.find((r) => r.id === selected);
      if (!here || !canExport(here)) return;
      // Before anything else: Space in a scroll container is a page down.
      event.preventDefault();
      return onPicked(togglePick(picked, here.id));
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
    // The arrows walk the list without closing a peek: moving the selection
    // is reading, and the panel still has the focus that holds it open.
    onSelect(to);
    // Keep the row the keyboard moved to in view, without moving the page.
    list.current?.querySelector<HTMLElement>(`[data-rule="${to}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  /** Picking a rule out of a peek is what the peek was opened for, so it
   *  closes behind the choice rather than sitting over what was chosen. */
  const choose = (id: number) => {
    setPeeking(false);
    onSelect(id);
  };

  /* What is picked, and the four things to do with it. Only while something
   * is: a bar that is always there is a bar nobody reads, and the count above
   * the list already says how many rules there are.
   *
   * Two lines, deliberately. Five controls and a count do not fit across a
   * panel somebody can drag down to 280px, so they used to wrap to wherever
   * they landed - "Delete 3" alone on a second row under the rest. The count
   * and the way out of it are the first line; what can be done to the picked
   * rules is the second. */
  const pickedBar = picked.size > 0 && (
    <div className="rule-picked" role="status">
      <div className="rule-picked-top">
        <span className="rule-picked-count">{plural(picked.size, 'rule')} picked</span>
        <Button size="sm" onClick={() => onPicked(new Set())}>
          Clear
        </Button>
      </div>
      <div className="rule-picked-acts">
        {/* A link, so the browser downloads it with the session cookie and
          nothing here has to hold a file. First, because taking the file
          is what ticking rules is mostly for. */}
        <a className="btn btn-sm btn-primary" href={exportHref} download={rulesExportName(picked.size)}>
          Export {picked.size === 1 ? 'rule' : `${picked.size} rules`}
        </a>
        {/* Always here while anything is ticked, and greyed when this
          account cannot do it to any of them: a button that disappeared
          would read as a console that cannot approve rules at all,
          which is what somebody with three approved rules ticked would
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
          manager refuses it: the page asks for the bytes and puts them
          on the clipboard, which no download policy is between. */}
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
    </div>
  );

  const panel = (
    <section
      className={cx('rule-panel', 'rule-list-panel', peek && 'is-peek')}
      aria-label="Rules"
      style={cssVar('--rule-list-w', `${pane.width}px`)}
    >
      {/* A peek is temporary and sits over the page, so there is no shared
          edge to drag; neither is there one where the list is the page. The
          handle belongs to a pane that is really open beside something. */}
      {!peek && split && (
        <div
          className={cx('rule-resize', pane.dragging && 'is-dragging')}
          aria-label="Resize the rule list"
          title="Drag to resize · double-click to reset"
          {...pane.handle}
        >
          {/* The grip is what makes the edge look draggable. It is inert to
              the pointer, so the press lands on the separator around it. */}
          <span className="rule-resize-grip" aria-hidden="true" />
        </div>
      )}
      <div className="rule-toolbar">
        <div className="rule-search">
          <span className="rule-search-icon" aria-hidden="true">
            ⌕
          </span>
          <input
            type="search"
            aria-label="Search rules"
            // Short enough not to be clipped at the pane's narrowest; what it
            // searches is more than a box can say anyway.
            placeholder="Search rules…"
            ref={searchBox}
            value={filters.search}
            onChange={(e) => set('search', e.target.value)}
          />
        </div>
        <Button
          size="sm"
          aria-expanded={filtersOpen}
          aria-controls="rule-filters"
          onClick={() => onFiltersOpen(!filtersOpen)}
        >
          Filters{narrowed > 0 ? ` (${narrowed})` : ''}
        </Button>
        {/* Open for good, or folded again: from a peek the one thing worth
            offering is keeping it, since letting go of it closes it anyway.
            Where there is nothing to fold it out of the way of, it is not
            offered at all - a button that folds the page away is not a
            button. */}
        {split && (
          <IconButton
            className="icon-btn-sm rule-toggle"
            label={peek ? 'Keep the rules open' : 'Hide the rules'}
            aria-expanded={!folded}
            onClick={() => {
              setPeeking(false);
              pane.toggle();
            }}
          >
            {peek ? '»' : '«'}
          </IconButton>
        )}
      </div>

      {filtersOpen && (
        /* Six ways to narrow, on one line of the panel rather than six.
         *
         * They were six labelled fields stacked two to a row, which is 370px
         * of chrome - more than half the list's height on a laptop - standing
         * between the search box and the first rule. Nobody reads a label
         * over a field whose only other state is "Any": the field says what
         * it narrows ("Any status", "Written by anyone"), so the label is the
         * thing it can be set to, and what is left is a row of picks that
         * wraps. A pick that is narrowing anything is drawn as set, so which
         * of the six is on can be seen without reading them. */
        <div className="rule-filters" id="rule-filters">
          <Narrow id="rule_status" label="Status" value={filters.status} onPick={(v) => set('status', v as RuleStatus)}>
            <option value="">Any status</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATE[s].label}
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
          <Narrow
            id="rule_scope"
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
          <Narrow
            id="rule_reach"
            label="Module, object or component"
            value={filters.reach}
            onPick={(v) => set('reach', v)}
          >
            <option value="">Anywhere in the catalog</option>
            {reaches.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Narrow>
          {/* Whether anything has ever been proved about it. The library's
              overview counts the rules nobody has run, and this is where
              that count lands. */}
          <Narrow
            id="rule_tested"
            label="Tested"
            value={filters.tested}
            onPick={(v) => set('tested', v as RuleFilters['tested'])}
          >
            <option value="">Tested or not</option>
            <option value="never">Never tested</option>
            <option value="yes">Tested at least once</option>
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
              className="rule-filters-clear"
              onClick={() =>
                onFilters({
                  ...filters,
                  ...{ status: '', severity: '', scope: '', reach: '', owner: '', tested: '' as const },
                })
              }
            >
              Clear filters
            </button>
          )}
        </div>
      )}

      <div className="rule-count">
        {/* The tick that picks the lot. "The lot" is what is shown, not the
            library: a filter is somebody narrowing to the rules they mean,
            and a button that quietly reached past it into the other four
            hundred would be the wrong button. */}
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
        <span className="rule-count-said">
          {shown.length === rules.length
            ? plural(rules.length, 'rule')
            : `${shown.length} of ${plural(rules.length, 'rule')}`}
        </span>
      </div>

      {/* Wide, the bar is the panel's footer and the list scrolls above it.
          Narrow, the list is the page: its last row is four hundred rules
          below the tick somebody has just put in, so the bar is drawn over
          the list instead, where the ticking is. Rendered where it is read
          rather than moved there with `order`, which would leave what is on
          screen and what is read out in a different order. */}
      {!split && pickedBar}

      {shown.length ? (
        /* A grid rather than a listbox, because a row has a tick in it and
           a tick is a control: a control inside a listbox option is a control
           inside a control, which no screen reader reaches and axe refuses
           (nested-interactive). A grid row's children are cells, and a cell
           may hold a control. Everything else is as it was - one tab stop,
           the arrows walking the selection through aria-activedescendant,
           and Space ticking the row that is selected. */
        <div
          /* Picking: every row shows its tick, not only the one under the
             pointer. Somebody who has ticked one rule is choosing a set of
             them, and hunting the next tick a row at a time is not choosing. */
          className={cx('rule-list', picked.size > 0 && 'is-picking')}
          role="grid"
          aria-label="Rules"
          aria-activedescendant={selected === null ? undefined : `rule-item-${selected}`}
          tabIndex={0}
          ref={list}
          onKeyDown={keyDown}
        >
          {shown.map((rule) => (
            <RuleListItem
              key={rule.id}
              rule={rule}
              where={writtenFor(rule, entries)}
              chosen={rule.id === selected}
              picked={picked.has(rule.id)}
              onPick={() => onPicked(togglePick(picked, rule.id))}
              onSelect={() => choose(rule.id)}
              menu={rowMenu(rule, me, actions)}
              // Back to the list, not to the row: the row is what is
              // selected, the list is what the arrows are typed into.
              onMenuClosed={() => list.current?.focus()}
            />
          ))}
        </div>
      ) : (
        <div className="rule-empty">
          {/* Nothing matched, which is a different thing from nothing being
              there: the way out of a search that found nothing is the search,
              not a new rule. */}
          <EmptyNote
            action={
              rules.length ? (
                <Button onClick={() => onFilters(NO_FILTERS)}>Clear search and filters</Button>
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
      )}

      {split && pickedBar}
    </section>
  );

  if (!folded) return panel;

  // Folded: a rail with the list drawn over the page while somebody is
  // looking at it. The dock is the same one the workspace's HDL structure
  // folds to (`lib/RailDock`).
  return (
    <RailDock
      label={`Show the rules — ${plural(shown.length, 'rule')}`}
      rail={plural(shown.length, 'rule')}
      peeking={peeking}
      onPeeking={setPeeking}
      onPin={pane.toggle}
    >
      {peeking && panel}
    </RailDock>
  );
}

function RuleListItem({
  rule,
  where,
  chosen,
  picked,
  onPick,
  onSelect,
  menu,
  onMenuClosed,
}: {
  rule: Rule;
  where: string;
  chosen: boolean;
  /** Ticked for export. Nothing to do with being selected: this row may be
   *  ticked while another is the one being read. */
  picked: boolean;
  onPick: () => void;
  onSelect: () => void;
  menu: MenuEntry[];
  onMenuClosed: () => void;
}) {
  const state = STATE[rule.status];
  /* The second line: where the rule applies, the two things that are only
     sometimes true about it, and then what it does. One line of it, clipped -
     a paragraph in a list is a paragraph nobody reads - which is why the two
     short facts come before the long one. Last, they were the first thing the
     clipping took, and "built in" is not a detail somebody wants to find by
     widening the panel. */
  const said = [
    where,
    rule.severity === 'warning' ? 'Warning' : '',
    rule.scope === 'common' ? 'Built in' : '',
    rule.description,
  ].filter(Boolean);
  return (
    /* The row's own menu, on the row rather than on a button in it: the list
       is read down its names, and a row of five controls per rule is what the
       library looked like before it was a list. Opening it also selects the
       rule, so what is being acted on is what is on the right. */
    <ContextMenu label={`${rule.name} — what to do with it`} actions={menu} onClosed={onMenuClosed}>
      {/* A row of a grid, not a button: it selects, it does not act.

          Two lines: the name with how the rule stands at the end of it, and
          under that where it applies and what it does. It was four lines and
          two columns of glyphs - a tick, a dot, a name, a description, a
          status pill, a severity pill, a tag, a place - which is 146px a rule,
          seven rules on a laptop, and the same fact said twice in two shapes
          (the dot and the pill both say "approved"). Said once each, a rule is
          two lines and the list holds fifteen. */}
      <div
        id={`rule-item-${rule.id}`}
        data-rule={rule.id}
        role="row"
        aria-selected={chosen}
        className={cx('rule-item', chosen && 'is-selected')}
        onClick={onSelect}
        onContextMenu={onSelect}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onSelect())}
        tabIndex={-1}
      >
        {/* The dot and the tick share one slot, because a rule is read far
            more often than it is filed into a export: the dot is what is
            there, and the tick fades in over it under the pointer, under the
            keyboard, and on every row at once while anything is picked. The
            tick used to hold a column of its own down the whole list, which
            is four hundred empty boxes to read past on the way to the names.

            The tick stops the click here: picking a rule for a file is not
            reading it, and a tick that also swapped the panel would make
            choosing twelve rules twelve trips through somebody else's SQL. */}
        <span className="rule-mark" role="gridcell">
          <span className={cx('rule-dot', state.tone)} aria-hidden="true" />
          {canExport(rule) && (
            <Checkbox
              className="rule-pick"
              aria-label={`Pick ${rule.name} to export`}
              checked={picked}
              // Out of the tab order on purpose: four hundred rules would
              // otherwise be four hundred tab stops between the search box and
              // the rule beside them. The list is the one stop, and Space on
              // the selected row is what ticks it.
              tabIndex={-1}
              onClick={(e) => e.stopPropagation()}
              onChange={onPick}
            />
          )}
        </span>
        <div className="rule-item-main" role="gridcell">
          <div className="rule-item-top">
            <span className="rule-item-name">{rule.name}</span>
            {/* Never the colour alone: the dot's own meaning, in the word
                for it, in a column of its own down the right of the list. A
                pill said the same thing in a box, and fifteen boxes down a
                column is a pattern that reads before the names do. */}
            <span className={cx('rule-item-state', state.tone)}>{state.label}</span>
          </div>
          <div className="rule-item-sub">{said.join(' · ') || 'No description'}</div>
        </div>
      </div>
    </ContextMenu>
  );
}
