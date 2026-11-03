/* A folded pane: the rail it leaves behind, and the pane itself drawn over
 * the page while somebody is looking at it.
 *
 * `usePane` folds a pane and remembers it; this is what folded looks like.
 * Both panes that fold - the Rule Library's list and the workspace's HDL
 * structure - are this, for the same reason the folding itself is shared: a
 * second implementation drifts from the first, and the drift is always in
 * the keyboard and the edges rather than in anything anyone demonstrates.
 *
 * What it is for: folding a pane bought the page its width back and cost a
 * click to open, a click to close, and a small button to find twice. Hover
 * gives the width back and asks for nothing - and a click still keeps it, so
 * the fold is a preference and not a wall.
 *
 * The peek is drawn over what sits beside it rather than pushing it along,
 * so nothing moves under the pointer on the way in or out: a pane that
 * pushed the page as it opened would take itself out from under the cursor
 * that opened it.
 */

import { cx } from '@charlie/ui';
import { useRef, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';

export function RailDock({
  /** What the rail is holding, read out to a screen reader: "Show the
   *  rules", "Show HDL structure". */
  label,
  /** The few words written down the rail itself. */
  rail,
  peeking,
  onPeeking,
  /** Keep it open for good: the fold is a preference, and this is where it
   *  is changed. */
  onPin,
  className,
  children,
}: {
  label: string;
  rail: ReactNode;
  peeking: boolean;
  onPeeking: (peeking: boolean) => void;
  onPin: () => void;
  /** The pane's own class, for anything about this dock that is its own -
   *  how wide the peek is, mostly. */
  className?: string;
  /** The pane, which the caller renders only while `peeking`. */
  children: ReactNode;
}) {
  const dock = useRef<HTMLDivElement>(null);
  // Set for the one focus event that Escape itself causes. Escape closes a
  // peek and hands the focus back to the rail rather than dropping it on the
  // page - and focus on the rail is what opens a peek, so without this the
  // two chase each other and Escape never closes anything.
  const dismissed = useRef(false);

  return (
    <div
      className={cx('pane-dock', className)}
      ref={dock}
      onPointerEnter={(event: PointerEvent<HTMLDivElement>) => {
        // Not on a touch screen: there is no hovering there, only a tap that
        // is about to land on the rail anyway, and a peek opened by it would
        // have nothing to close it.
        if (event.pointerType !== 'touch') onPeeking(true);
      }}
      onPointerLeave={() => {
        // Unless the keyboard is in there. Reading a pane means typing into
        // it - a search box, a filter - and the pointer is nowhere near the
        // keys by then; a peek that closed when the hand left the mouse
        // would take the box out from under what was being typed into it.
        if (!dock.current?.contains(document.activeElement)) onPeeking(false);
      }}
      // The keyboard opens it the same way, and closes it when the focus
      // leaves for something outside - which is what `relatedTarget` is.
      onFocus={() => {
        if (dismissed.current) {
          dismissed.current = false;
          return;
        }
        onPeeking(true);
      }}
      onBlur={(event: FocusEvent<HTMLDivElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onPeeking(false);
      }}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== 'Escape' || !peeking) return;
        event.stopPropagation();
        dismissed.current = true;
        onPeeking(false);
        dock.current?.querySelector<HTMLElement>('.pane-rail')?.focus();
      }}
    >
      {/* The whole rail is the button. Both of these rails were a 44px strip
          that lit up under the pointer along its length and did nothing,
          with the one thing that opened the pane a 20px square at the top -
          a control everywhere it looked like one, and almost nowhere else. */}
      <button
        type="button"
        className="pane-rail"
        aria-expanded={false}
        aria-label={label}
        title="Hover to look, click to keep it open"
        onClick={() => {
          onPeeking(false);
          onPin();
        }}
      >
        <span className="pane-rail-icon" aria-hidden="true">
          »
        </span>
        <span className="pane-rail-label" aria-hidden="true">
          {rail}
        </span>
      </button>
      {children}
    </div>
  );
}
