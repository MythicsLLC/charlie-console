/* A dropdown that is checkboxes: one field, several answers.
 *
 * For the places where the answer is a combination rather than a choice -
 * which attributes start a count again, say. A row of checkboxes would say
 * the same thing, but a component's attributes run to hundreds of them, and
 * a list that long inside a table cell is not a field any more.
 *
 * So it is a button that says what is chosen and a panel that holds the
 * boxes, with a filter once there are more than a handful. Not on Radix,
 * unlike the Modal and the ContextMenu: there is no popover package in here
 * yet, and what this needs from one - close on Escape, close on a click
 * elsewhere, focus back on the button - is less code than adding the
 * dependency.
 *
 * What it does not do is close when a box is ticked. A combination is picked
 * a box at a time, and a panel that shut after the first one would make the
 * second answer a second trip. `onClosed` fires once, when the panel goes,
 * which is where a caller that saves as a field is left should save.
 */

import { useEffect, useId, useRef, useState } from 'react';

import { cx } from './components';

export interface CheckOption {
  /** What is stored, and what the label says unless `label` says otherwise. */
  value: string;
  label?: string;
  /** A quieter second line, e.g. what the value is. */
  note?: string;
}

export function CheckMenu({
  label,
  options,
  chosen,
  onChange,
  onClosed,
  placeholder = 'Nothing chosen',
  empty = 'Nothing to choose from.',
  filterFrom = 8,
  filterLabel = 'Filter',
  className,
}: {
  /** The field's name, read out on the button and over the panel. */
  label: string;
  options: CheckOption[];
  chosen: string[];
  /** The whole answer, in the order the options are offered. */
  onChange: (values: string[]) => void;
  /** Once, as the panel closes: where a form that saves as a field is left
   *  does its saving. */
  onClosed?: () => void;
  /** What the button says while nothing is chosen. */
  placeholder?: string;
  /** What the panel says when there is nothing to offer. */
  empty?: string;
  /** How many options before the panel gets a filter box. */
  filterFrom?: number;
  filterLabel?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  /* Closing is one thing however it happens - Escape, a click elsewhere, the
     button again - so that `onClosed` fires once per opening and a caller
     can save there without counting. */
  const shut = (focus = false) => {
    if (!open) return;
    setOpen(false);
    setFilter('');
    onClosed?.();
    if (focus) trigger.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) shut();
    };
    // Pointerdown rather than click: a mousedown that starts outside and
    // ends inside is still a click elsewhere, and waiting for the click lets
    // a box be ticked by the gesture that was closing the panel.
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  });

  const held = new Set(chosen);
  // In the order the options are offered, not the order they were ticked: a
  // combination read back has to read the same way twice, and the list it
  // is compared against is the one on screen.
  const toggle = (value: string) => {
    const next = held.has(value) ? chosen.filter((v) => v !== value) : [...chosen, value];
    const order = options.map((o) => o.value);
    onChange([...next].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
  };

  /** What the button says: the names while they fit, and a count for the
   *  rest, because a cell is not as wide as a combination can be. */
  const said =
    chosen.length === 0
      ? placeholder
      : chosen.length <= 2
        ? chosen.join(', ')
        : `${chosen[0]} +${chosen.length - 1} more`;
  const shown = options.filter((o) => (o.label ?? o.value).toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <div className={cx('check-menu', className)} ref={box} onKeyDown={(e) => e.key === 'Escape' && open && shut(true)}>
      <button
        type="button"
        ref={trigger}
        className={cx('check-menu-trigger', chosen.length === 0 && 'is-empty')}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        // The whole combination, for the one that does not fit the button.
        title={chosen.length ? chosen.join(', ') : undefined}
        onClick={() => (open ? shut() : setOpen(true))}
      >
        <span className="check-menu-said">{said}</span>
        <span className="check-menu-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <div className="check-menu-panel" id={panelId} role="group" aria-label={label}>
          {options.length >= filterFrom && (
            <input
              className="check-menu-filter"
              aria-label={filterLabel}
              placeholder={`${filterLabel}…`}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              autoFocus
            />
          )}
          <div className="check-menu-list">
            {options.length === 0 ? (
              <p className="check-menu-none">{empty}</p>
            ) : shown.length === 0 ? (
              <p className="check-menu-none">Nothing matches {filter.trim()}.</p>
            ) : (
              shown.map((option) => (
                <label className="check-menu-item" key={option.value}>
                  <input type="checkbox" checked={held.has(option.value)} onChange={() => toggle(option.value)} />
                  <span>
                    {option.label ?? option.value}
                    {option.note && <span className="check-menu-note">{option.note}</span>}
                  </span>
                </label>
              ))
            )}
          </div>
          {chosen.length > 0 && (
            <button type="button" className="check-menu-clear" onClick={() => onChange([])}>
              Clear {chosen.length === 1 ? 'it' : `all ${chosen.length}`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
