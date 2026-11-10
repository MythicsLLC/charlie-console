/* A right-click menu on a row, in the mockup's own `.ctx-menu` clothes.
 *
 * On Radix, for the same reasons the Modal is: it places the menu at the
 * pointer and keeps it inside the viewport, it moves focus into the menu and
 * gives it back on the way out, the arrows and Escape work, and typing a
 * letter jumps to the item that starts with it.
 *
 * The actions are given as data rather than as children so that a caller can
 * decide what a row may do from the row itself - a rule somebody may not
 * edit does not offer Edit - and so the same list can be read back in a
 * test without rendering a menu.
 */

import * as Menu from '@radix-ui/react-context-menu';
import type { ReactNode } from 'react';

import { cx } from './components';

export interface MenuAction {
  /** What it says, and what a screen reader reads out. */
  label: string;
  /** A glyph in the gutter. Decorative - the label carries the meaning. */
  icon?: string;
  onSelect: () => void;
  disabled?: boolean;
  /** Destructive: red, and worth setting apart with a `'separator'`. */
  danger?: boolean;
}

/** One line of a menu: something to do, or a rule between two groups. */
export type MenuEntry = MenuAction | 'separator';

export function ContextMenu({
  label,
  actions,
  children,
  onClosed,
}: {
  /** What this menu is for, e.g. the rule's name. Read out when it opens. */
  label: string;
  actions: MenuEntry[];
  children: ReactNode;
  /** Where focus belongs once the menu closes. Radix hands it back to the
   *  row by default, which is right for a row that can be tabbed to and
   *  wrong for one inside a listbox - there the list holds the focus and
   *  the keys, and the row is only what is selected. */
  onClosed?: () => void;
}) {
  // Nothing to offer: the row is the row, and a right-click is the browser's
  // own menu rather than an empty box of ours.
  if (!actions.some((entry) => entry !== 'separator')) return <>{children}</>;
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{children}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="ctx-menu"
          aria-label={label}
          collisionPadding={8}
          loop
          onCloseAutoFocus={(event) => {
            if (!onClosed) return;
            event.preventDefault();
            onClosed();
          }}
        >
          {actions.map((entry, i) =>
            entry === 'separator' ? (
              // Index as the key: a rule between two groups has nothing else
              // to be identified by, and the list is not reordered.
              <Menu.Separator key={`sep-${i}`} className="ctx-menu-sep" />
            ) : (
              <Menu.Item
                key={entry.label}
                className={cx('ctx-menu-item', entry.danger && 'danger')}
                disabled={entry.disabled}
                onSelect={entry.onSelect}
              >
                <span className="ctx-menu-icon" aria-hidden="true">
                  {entry.icon}
                </span>
                {entry.label}
              </Menu.Item>
            ),
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
