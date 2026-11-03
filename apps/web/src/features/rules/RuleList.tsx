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
import { useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';

import type { ComponentPath, Rule, RuleScope, RuleSeverity, RuleStatus } from '../../api/core';
import { cssVar } from '../../lib/css';
import { plural } from '../../lib/format';
import { usePane } from '../../lib/usePane';
import { choices, narrowing, STATE, stepped, writtenFor, type RuleFilters } from './library';

const SCOPES: { id: RuleScope; label: string }[] = [
  { id: 'component', label: 'One component' },
  { id: 'business_object', label: 'A business object' },
  { id: 'module', label: 'A module' },
  { id: 'global', label: 'Any component' },
  { id: 'common', label: 'Built in' },
];

const STATUSES: RuleStatus[] = ['draft', 'configured', 'approved'];
const SEVERITIES: RuleSeverity[] = ['error', 'warning'];

/** Where this pane's width and fold are remembered, and how far it may go.
 *  The floor keeps a rule's name and its badges readable; the ceiling leaves
 *  the rule itself the larger half of a 1100px screen. */
const KEYS = { collapsed: 'charlie-rules-collapsed', width: 'charlie-rules-width' };
const WIDTH = { min: 280, max: 720, start: 440 };

export function RuleList({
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
  // Folded, dragged and remembered by the same thing the workspace's HDL
  // structure pane is (`lib/usePane`): a grip on the edge the two panels
  // share, a double-click back to where it started, the arrows for a
  // keyboard, and both remembered in this browser.
  const pane = usePane(KEYS, WIDTH);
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
    onSelect(to);
    // Keep the row the keyboard moved to in view, without moving the page.
    list.current?.querySelector<HTMLElement>(`[data-rule="${to}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  if (pane.collapsed) {
    return (
      // Folded to a rail: the rule beside it gets the whole page, and the
      // rail says what is behind it and brings it back.
      <aside className="rule-panel is-rail" aria-label="Rules">
        <IconButton
          className="icon-btn-sm rule-toggle"
          label="Show the rules"
          aria-expanded={false}
          onClick={pane.toggle}
        >
          »
        </IconButton>
        <span className="rule-rail-label">{plural(shown.length, 'rule')}</span>
      </aside>
    );
  }

  return (
    <section
      className="rule-panel rule-list-panel"
      aria-label="Rules"
      style={cssVar('--rule-list-w', `${pane.width}px`)}
    >
      <div
        className={cx('rule-resize', pane.dragging && 'is-dragging')}
        aria-label="Resize the rule list"
        title="Drag to resize · double-click to reset"
        {...pane.handle}
      >
        {/* The grip is what makes the edge look draggable. It is inert to the
            pointer, so the press lands on the separator around it. */}
        <span className="rule-resize-grip" aria-hidden="true" />
      </div>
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
        <Button size="sm" variant="primary" onClick={onNew}>
          + New rule
        </Button>
        <IconButton className="icon-btn-sm rule-toggle" label="Hide the rules" aria-expanded onClick={pane.toggle}>
          «
        </IconButton>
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
              onSelect={() => onSelect(rule.id)}
            />
          ))}
        </div>
      ) : (
        <div className="rule-empty">
          <EmptyNote
            action={
              <Button variant="primary" onClick={onNew}>
                + New rule
              </Button>
            }
          >
            {rules.length ? 'No rule matches that.' : 'No rules yet.'}
          </EmptyNote>
        </div>
      )}
    </section>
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
