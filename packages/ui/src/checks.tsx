/* A dropdown that is checkboxes: one field, several answers.
 *
 * For the places where the answer is a combination rather than a choice -
 * which attributes start a count again, say. A row of checkboxes would say
 * the same thing, but a component's attributes run to hundreds of them, and
 * a list that long inside a table cell is not a field any more.
 *
 * So it is a field that says what is chosen and a panel that holds the
 * boxes. The field is built to be indistinguishable from the `<select>` it
 * sits beside - the same box, the same chevron a native select draws, the
 * same focus ring as every other input - because it is the same kind of
 * answer, and a control that almost matches its neighbour reads as a mistake
 * rather than as a different control.
 *
 * Not on Radix, unlike the Modal and the ContextMenu: there is no popover
 * package in here yet, and what this needs from one - close on Escape, close
 * on a click elsewhere, focus back on the field, open upwards when there is
 * no room below - is less code than adding the dependency.
 *
 * What it does not do is close when a box is ticked. A combination is picked
 * a box at a time, and a panel that shut after the first one would make the
 * second answer a second trip. `onClosed` fires once, when the panel goes,
 * which is where a caller that saves as a field is left should save.
 */

import { useLayoutEffect, useId, useRef, useState, type CSSProperties } from 'react';

import { Checkbox, cx } from './components';
import { ChevronIcon } from './icons';

export interface CheckOption {
  /** What is stored, and what the label says unless `label` says otherwise. */
  value: string;
  label?: string;
  /** A quieter second line, e.g. why this one is unusual. */
  note?: string;
}

/* Room the panel wants before it opens downwards, and the width it is
   allowed - the panel's own rule in CSS, named here because where it opens
   is settled before it has been laid out. */
const PANEL = 300;
const PANEL_MIN = 232;
const PANEL_MAX = 340;
/** The gap it leaves between itself and the field, and the edge it stops at. */
const GAP = 6;
/** Less room than this and it is not a list any more, so it overhangs. */
const LEAST = 132;

interface Edges {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/* What the panel has to stay inside. Not the window: every one of these so
   far sits in a dialog whose body scrolls, and that body is what clips the
   panel and what a panel hanging over the edge makes scroll. So the box is
   the nearest ancestor that clips its children, cut down to the window.

   This is what the two placement answers are measured against. A panel
   opening downwards from a row near the dialog's foot used to be a list
   with no visible bottom, because the window had room where the dialog had
   none; and a panel hanging right from a column three-quarters of the way
   across pushed the body sideways, so the dialog grew a scrollbar along the
   bottom the moment a dropdown opened. */
function clipBox(el: HTMLElement | null): Edges {
  const view = { top: 0, right: window.innerWidth, bottom: window.innerHeight, left: 0 };
  for (let at = el?.parentElement; at; at = at.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(at);
    if (overflowX === 'visible' && overflowY === 'visible') continue;
    const box = at.getBoundingClientRect();
    // A box with no size is not a constraint, it is a layout nobody has
    // measured - jsdom gives every element one - so keep looking.
    if (box.width < 1 || box.height < 1) continue;
    return {
      top: Math.max(box.top, view.top),
      right: Math.min(box.right, view.right),
      bottom: Math.min(box.bottom, view.bottom),
      left: Math.max(box.left, view.left),
    };
  }
  return view;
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
  /** The field's name, read out on the field and over the panel. */
  label: string;
  options: CheckOption[];
  chosen: string[];
  /** The whole answer, in the order the options are offered. */
  onChange: (values: string[]) => void;
  /** Once, as the panel closes: where a form that saves as a field is left
   *  does its saving. */
  onClosed?: () => void;
  /** What the field says while nothing is chosen. */
  placeholder?: string;
  /** What the panel says when there is nothing to offer. */
  empty?: string;
  /** How many options before the panel gets a filter box. */
  filterFrom?: number;
  filterLabel?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const [rightward, setRightward] = useState(false);
  const [room, setRoom] = useState(PANEL);
  const [filter, setFilter] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  /* Closing is one thing however it happens - Escape, a click elsewhere, the
     field again - so that `onClosed` fires once per opening and a caller can
     save there without counting. */
  const shut = (focus = false) => {
    if (!open) return;
    setOpen(false);
    setFilter('');
    onClosed?.();
    if (focus) trigger.current?.focus();
  };

  /* Where it opens, settled before it is painted and against the box that
     clips it rather than the window. Down and leftwards unless there is not
     the room, and then whichever side has more of it; what room there is
     goes to the panel as its height, so a panel that fits nowhere is short
     rather than cut off. */
  const show = () => {
    const at = trigger.current?.getBoundingClientRect();
    if (!at) {
      setOpen(true);
      return;
    }
    const edge = clipBox(trigger.current);
    const under = edge.bottom - at.bottom - GAP;
    const over = at.top - edge.top - GAP;
    const up = under < PANEL && over > under;
    setAbove(up);
    setRoom(Math.max(LEAST, Math.min(PANEL, Math.floor(up ? over : under))));
    // The width it would take if it opened leftwards, which is the field's
    // own width once the field is wider than the panel's floor.
    const wide = Math.min(PANEL_MAX, Math.max(at.width, PANEL_MIN));
    setRightward(at.left + wide > edge.right - GAP && at.right - wide >= edge.left);
    setOpen(true);
  };

  useLayoutEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) shut();
    };
    // Pointerdown rather than click: a mousedown that starts outside and
    // ends inside is still a click elsewhere, and waiting for the click lets
    // a box be ticked by the gesture that was closing the panel.
    document.addEventListener('pointerdown', away);

    /* Escape closes the panel and stops there.

       On `window`, in the capture phase, which is the only place early
       enough: a Radix dialog listens for Escape on `document` capturing,
       and this field is often inside one. Left to bubble, one Escape shut
       the panel AND the dialog holding it - somebody closing a dropdown
       lost the form they were filling in, and the combination they had
       half-picked with it. Capture on `window` runs before `document`'s,
       so the stop lands before the dialog is told. */
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      shut(true);
    };
    window.addEventListener('keydown', escape, true);

    return () => {
      document.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', escape, true);
    };
  });

  const held = new Set(chosen);
  // In the order the options are offered, not the order they were ticked: a
  // combination read back has to read the same way twice, and the list it is
  // compared against is the one on screen.
  const toggle = (value: string) => {
    const next = held.has(value) ? chosen.filter((v) => v !== value) : [...chosen, value];
    const order = options.map((o) => o.value);
    onChange([...next].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
  };

  /** What the field says: the names while they fit, and a count for the
   *  rest, because a cell is not as wide as a combination can be. */
  const said =
    chosen.length === 0 ? placeholder : chosen.length <= 2 ? chosen.join(', ') : `${chosen[0]} +${chosen.length - 1}`;
  const shown = options.filter((o) => (o.label ?? o.value).toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <div className={cx('check-menu', open && 'is-open', className)} ref={box}>
      <button
        type="button"
        ref={trigger}
        className={cx('check-menu-trigger', chosen.length === 0 && 'is-empty')}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        // The whole combination, for the one that does not fit the field.
        title={chosen.length ? chosen.join(', ') : undefined}
        onClick={() => (open ? shut() : show())}
      >
        <span className="check-menu-said">{said}</span>
        <ChevronIcon className="check-menu-caret" size={15} />
      </button>
      {open && (
        <div
          className={cx('check-menu-panel', above && 'is-above', rightward && 'is-rightward')}
          // The height it may reach, which is the room measured above: the
          // list inside it takes what the filter and the count leave.
          style={{ '--check-menu-room': `${room}px` } as CSSProperties}
          id={panelId}
          role="group"
          aria-label={label}
        >
          {options.length >= filterFrom && (
            <div className="check-menu-head">
              <input
                className="check-menu-filter"
                aria-label={filterLabel}
                placeholder={`${filterLabel}…`}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                autoFocus
              />
            </div>
          )}
          <div className="check-menu-list">
            {options.length === 0 ? (
              <p className="check-menu-none">{empty}</p>
            ) : shown.length === 0 ? (
              <p className="check-menu-none">Nothing matches {filter.trim()}.</p>
            ) : (
              shown.map((option) => (
                <label className="check-menu-item" key={option.value}>
                  <Checkbox checked={held.has(option.value)} onChange={() => toggle(option.value)} />
                  <span className="check-menu-name">
                    {option.label ?? option.value}
                    {option.note && <span className="check-menu-note">{option.note}</span>}
                  </span>
                </label>
              ))
            )}
          </div>
          {chosen.length > 0 && (
            <div className="check-menu-foot">
              <span className="dim">{chosen.length} chosen</span>
              <button type="button" className="check-menu-clear" onClick={() => onChange([])}>
                Clear
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
