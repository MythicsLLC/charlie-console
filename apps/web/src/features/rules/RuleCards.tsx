/* The library as cards under the catalog's own headings.
 *
 * The table answers "which rule was it"; this answers "what do we check on
 * Worker". Three hundred rules are three hundred rules in any single list,
 * and somebody who does not already know the name is not reading down one -
 * they are looking at a part of the catalog. So the rules sit under the
 * module, business object and component they are written for, each heading
 * carrying its count and folding away.
 *
 * It is the same rules in the same order as the table, filed rather than
 * listed, and everything a row does a card does: a tick that is not the
 * selection, the right-click menu, and a click that opens the rule.
 */

import { Checkbox, ContextMenu, cx, Tag, type MenuEntry } from '@charlie/ui';
import { useRef, useState } from 'react';

import type { Rule } from '../../api/core';
import { plural, relTime } from '../../lib/format';
import type { RuleGroup } from './grouping';
import { canExport, STATE, stepped } from './library';

export function RuleCards({
  groups,
  shown,
  selected,
  onSelect,
  onOpen,
  picked,
  anyPicked,
  onPick,
  menuFor,
}: {
  groups: RuleGroup[];
  /** The same rules flat and in the same order, for the arrows: they walk
   *  the page as it reads, straight from the end of one heading into the
   *  start of the next. */
  shown: Rule[];
  selected: number | null;
  onSelect: (id: number) => void;
  onOpen: (id: number) => void;
  picked: ReadonlySet<number>;
  anyPicked: boolean;
  onPick: (id: number) => void;
  menuFor: (rule: Rule) => MenuEntry[];
}) {
  const box = useRef<HTMLDivElement>(null);
  // Headings that have been folded away. Folded rather than open is what is
  // remembered, so a heading that arrives from a new search is open.
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  const fold = (key: string) => {
    const next = new Set(shut);
    if (!next.delete(key)) next.add(key);
    setShut(next);
  };

  const card = (id: number) => box.current?.querySelector<HTMLElement>(`[data-rule="${id}"]`) ?? null;

  /* How far up or down is a row of cards. The grid wraps to the width it is
   * given, so the number across is not a constant to be written here: it is
   * read off the page, as the cards that start at the same height as this
   * one. Without it the down arrow would move one card to the right, which
   * is not what a grid of cards means by down. */
  function across(id: number): number {
    const here = card(id);
    const row = here?.parentElement?.children;
    if (!here || !row) return 1;
    const top = here.offsetTop;
    let n = 0;
    for (const sib of row) if ((sib as HTMLElement).offsetTop === top) n += 1;
    return Math.max(1, n);
  }

  function keyDown(event: React.KeyboardEvent) {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      if (selected === null) return;
      event.preventDefault();
      card(selected)?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 0, clientY: 0 }));
      return;
    }
    if (event.key === ' ' && selected !== null) {
      event.preventDefault();
      return onPick(selected);
    }
    if (event.key === 'Enter' && selected !== null) {
      event.preventDefault();
      return onOpen(selected);
    }
    const sideways = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    const vertical = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    const by = sideways || (vertical && selected !== null ? vertical * across(selected) : 0);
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
    // Highlighting, not opening: the same split the table makes, for the
    // same reason - walking three hundred cards must not fetch three
    // hundred rules.
    onSelect(to);
    card(to)?.scrollIntoView({ block: 'nearest' });
  }

  return (
    <div
      className="rule-cards"
      ref={box}
      role="grid"
      aria-label="Rules by where they are written"
      aria-activedescendant={selected === null ? undefined : `rule-card-${selected}`}
      tabIndex={0}
      onKeyDown={keyDown}
    >
      {groups.map((group) => {
        const open = !shut.has(group.key);
        return (
          <section className="rule-group" key={group.key}>
            <h3 className="rule-group-head">
              <button type="button" className="rule-group-fold" aria-expanded={open} onClick={() => fold(group.key)}>
                <span className={cx('rule-group-caret', open && 'is-open')} aria-hidden="true">
                  ›
                </span>
                {/* The spaces between these are text nodes of their own,
                    not the flex gap. A gap is drawn and not read, and a
                    space at the end of a span is trimmed back off when the
                    heading's name is worked out - which is how this came to
                    be announced as "Core HR › Worker ›PersonName2". */}
                {group.trail && <span className="rule-group-trail">{group.trail} ›</span>}{' '}
                <span className="rule-group-name">{group.name}</span>{' '}
                <span className="rule-group-n">{group.rules.length}</span>
              </button>
            </h3>
            {open && (
              <div className="rule-group-cards" role="row">
                {group.rules.map((rule) => (
                  <RuleCard
                    key={rule.id}
                    rule={rule}
                    chosen={rule.id === selected}
                    picked={picked.has(rule.id)}
                    anyPicked={anyPicked}
                    onPick={() => onPick(rule.id)}
                    onOpen={() => onOpen(rule.id)}
                    menu={menuFor(rule)}
                    onMenuClosed={() => box.current?.focus()}
                  />
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function RuleCard({
  rule,
  chosen,
  picked,
  anyPicked,
  onPick,
  onOpen,
  menu,
  onMenuClosed,
}: {
  rule: Rule;
  chosen: boolean;
  picked: boolean;
  anyPicked: boolean;
  onPick: () => void;
  onOpen: () => void;
  menu: MenuEntry[];
  onMenuClosed: () => void;
}) {
  const state = STATE[rule.status];
  return (
    <ContextMenu label={`${rule.name} — what to do with it`} actions={menu} onClosed={onMenuClosed}>
      <div
        id={`rule-card-${rule.id}`}
        data-rule={rule.id}
        role="gridcell"
        aria-selected={chosen}
        className={cx('rule-card', chosen && 'is-selected', picked && 'is-picked')}
        onClick={onOpen}
      >
        <div className="rule-card-top">
          {/* The state leads the card. On a row it is a column somebody's
              eye runs down; on a card there is no column, so it is said
              first - in the word, with the dot beside it, never the colour
              alone. */}
          <span className={cx('rule-dot', state.tone)} aria-hidden="true" />
          <span className={cx('rule-state', state.tone)}>{state.label}</span>
          {rule.severity === 'warning' && <span className="rule-sev is-warning">Warning</span>}
          {rule.scope === 'common' && <Tag>built in</Tag>}
          <span className="rule-card-gap" />
          {canExport(rule) && (
            <Checkbox
              className={cx('rule-pick', anyPicked && 'is-shown')}
              aria-label={`Pick ${rule.name} to export`}
              checked={picked}
              tabIndex={-1}
              onClick={(e) => e.stopPropagation()}
              onChange={onPick}
            />
          )}
        </div>
        <div className="rule-card-name">{rule.name}</div>
        <div className="rule-card-desc">{rule.description || 'No description'}</div>
        <div className="rule-card-foot">
          {rule.testedAt ? (
            <span title={`${rule.testedAt}${rule.testedBy ? ` by ${rule.testedBy}` : ''}`}>
              Tested {relTime(rule.testedAt)}
            </span>
          ) : (
            <span className="rule-never">Never tested</span>
          )}
          {rule.usage > 0 && <span className="rule-card-usage">{plural(rule.usage, 'workspace')}</span>}
        </div>
      </div>
    </ContextMenu>
  );
}
