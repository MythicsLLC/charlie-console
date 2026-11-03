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

import { Button, cx, EmptyNote, IconButton, Tag } from '@charlie/ui';
import { useRef, useState, type FocusEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from 'react';

import type { ComponentPath, Rule, RuleScope, RuleSeverity, RuleStatus } from '../../api/core';
import { cssVar } from '../../lib/css';
import { plural } from '../../lib/format';
import { type Pane } from '../../lib/usePane';
import { choices, narrowing, NO_FILTERS, STATE, stepped, writtenFor, type RuleFilters } from './library';

const SCOPES: { id: RuleScope; label: string }[] = [
  { id: 'component', label: 'One component' },
  { id: 'business_object', label: 'A business object' },
  { id: 'module', label: 'A module' },
  { id: 'global', label: 'Any component' },
  { id: 'common', label: 'Built in' },
];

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
}) {
  const list = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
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
  // Set for the one focus event that Escape itself causes. Escape closes a
  // peek and hands the focus back to the rail rather than dropping it on the
  // page - and focus on the rail is what opens a peek, so without this the
  // two chase each other and Escape never closes anything.
  const dismissed = useRef(false);
  const { reaches, owners } = choices(rules, entries);
  const narrowed = narrowing(filters);
  const set = <K extends keyof RuleFilters>(key: K, value: RuleFilters[K]) => onFilters({ ...filters, [key]: value });

  /** The arrows walk the list, Home and End jump it: a listbox's own keys. */
  function keyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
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
        <div className="rule-filters" id="rule-filters">
          <div className="rule-filter">
            <label htmlFor="rule_status">Status</label>
            <select
              id="rule_status"
              value={filters.status}
              onChange={(e) => set('status', e.target.value as RuleStatus)}
            >
              <option value="">Any</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATE[s].label}
                </option>
              ))}
            </select>
          </div>
          <div className="rule-filter">
            <label htmlFor="rule_sev">Validation type</label>
            <select
              id="rule_sev"
              value={filters.severity}
              onChange={(e) => set('severity', e.target.value as RuleSeverity)}
            >
              <option value="">Any</option>
              {SEVERITIES.map((s) => (
                <option key={s} value={s}>
                  {s === 'error' ? 'Error' : 'Warning'}
                </option>
              ))}
            </select>
          </div>
          <div className="rule-filter">
            <label htmlFor="rule_scope">Written for</label>
            <select id="rule_scope" value={filters.scope} onChange={(e) => set('scope', e.target.value as RuleScope)}>
              <option value="">Any level</option>
              {SCOPES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
          <div className="rule-filter">
            <label htmlFor="rule_reach">Module, object or component</label>
            <select id="rule_reach" value={filters.reach} onChange={(e) => set('reach', e.target.value)}>
              <option value="">Anywhere</option>
              {reaches.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
          {/* Whether anything has ever been proved about it. The library's
              overview counts the rules nobody has run, and this is where
              that count lands. */}
          <div className="rule-filter">
            <label htmlFor="rule_tested">Tested</label>
            <select
              id="rule_tested"
              value={filters.tested}
              onChange={(e) => set('tested', e.target.value as RuleFilters['tested'])}
            >
              <option value="">Either way</option>
              <option value="never">Never tested</option>
              <option value="yes">Tested at least once</option>
            </select>
          </div>
          <div className="rule-filter">
            <label htmlFor="rule_owner">Written by</label>
            <select id="rule_owner" value={filters.owner} onChange={(e) => set('owner', e.target.value)}>
              <option value="">Anyone</option>
              {owners.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </div>
          {narrowed > 0 && (
            <div className="rule-filter rule-filter-clear">
              <Button
                size="sm"
                onClick={() =>
                  onFilters({
                    ...filters,
                    ...{ status: '', severity: '', scope: '', reach: '', owner: '', tested: '' as const },
                  })
                }
              >
                Clear filters
              </Button>
            </div>
          )}
        </div>
      )}

      <div className="rule-count">
        {shown.length === rules.length
          ? plural(rules.length, 'rule')
          : `${shown.length} of ${plural(rules.length, 'rule')}`}
      </div>

      {shown.length ? (
        <div
          className="rule-list"
          role="listbox"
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
              onSelect={() => choose(rule.id)}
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
    </section>
  );

  if (!folded) return panel;

  return (
    // Folded: a rail the width of a scrollbar, with the list it is holding
    // drawn over the page while the pointer is on it.
    //
    // The whole rail is the button. It was a 44px strip that lit up under
    // the pointer and did nothing, with the one thing that opened the list
    // a 20px square at the top of it - so the rail looked like a control
    // everywhere and was one almost nowhere.
    <div
      className="rule-dock"
      ref={dock}
      onPointerEnter={(event: PointerEvent<HTMLDivElement>) => {
        // Not on a touch screen: there is no hovering there, only a tap
        // that is about to land on the rail anyway, and a peek opened by it
        // would have nothing to close it.
        if (event.pointerType !== 'touch') setPeeking(true);
      }}
      onPointerLeave={() => {
        // Unless the keyboard is in there. Searching the list means typing
        // into it, and the pointer is nowhere near the keys - a peek that
        // closed when the hand left the mouse would take the search box out
        // from under what was being typed into it.
        if (!dock.current?.contains(document.activeElement)) setPeeking(false);
      }}
      // The keyboard opens it the same way, and closes it when the focus
      // leaves for something outside - which is what `relatedTarget` is.
      onFocus={() => {
        if (dismissed.current) {
          dismissed.current = false;
          return;
        }
        setPeeking(true);
      }}
      onBlur={(event: FocusEvent<HTMLDivElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setPeeking(false);
      }}
      // Escape closes it from the keyboard, and hands the focus back to the
      // rail rather than dropping it on the page.
      onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (event.key !== 'Escape' || !peeking) return;
        event.stopPropagation();
        dismissed.current = true;
        setPeeking(false);
        dock.current?.querySelector<HTMLElement>('.rule-rail')?.focus();
      }}
    >
      <button
        type="button"
        className="rule-rail"
        aria-expanded={false}
        aria-label={`Show the rules — ${plural(shown.length, 'rule')}`}
        title="Hover to look, click to keep it open"
        onClick={() => {
          setPeeking(false);
          pane.toggle();
        }}
      >
        <span className="rule-rail-icon" aria-hidden="true">
          »
        </span>
        <span className="rule-rail-label" aria-hidden="true">
          {plural(shown.length, 'rule')}
        </span>
      </button>
      {peeking && panel}
    </div>
  );
}

function RuleListItem({
  rule,
  where,
  chosen,
  onSelect,
}: {
  rule: Rule;
  where: string;
  chosen: boolean;
  onSelect: () => void;
}) {
  const state = STATE[rule.status];
  return (
    // A row of a listbox, not a button: it selects, it does not act.
    <div
      id={`rule-item-${rule.id}`}
      data-rule={rule.id}
      role="option"
      aria-selected={chosen}
      className={cx('rule-item', chosen && 'is-selected')}
      onClick={onSelect}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onSelect())}
      tabIndex={-1}
    >
      <span className={cx('rule-dot', state.tone)} aria-hidden="true" />
      <div className="rule-item-main">
        <div className="rule-item-name">{rule.name}</div>
        <div className="rule-item-desc">{rule.description || 'No description'}</div>
        <div className="rule-item-meta">
          <span className={cx('rule-badge', state.tone)}>{state.label}</span>
          {rule.severity === 'warning' && <span className="rule-badge is-warning">Warning</span>}
          {rule.scope === 'common' && <Tag>built in</Tag>}
          {where && <span className="rule-item-where">{where}</span>}
        </div>
      </div>
    </div>
  );
}
