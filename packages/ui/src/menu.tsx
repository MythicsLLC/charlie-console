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
  /** What choosing it does. Left out on an entry that is a file: there the
   *  browser does the work and there is nothing for the page to run. */
  onSelect?: () => void;
  /** A file this entry downloads, which makes the entry a real
   *  `<a href download>` rather than something that fetches.
   *
   *  Every download in the console is a link somebody clicked where it can
   *  be, because a managed browser weighs that differently from an anchor a
   *  script made, clicked and threw away - and because a response that
   *  fails arrives as a failed download rather than as a page that has
   *  replaced the console. */
  href?: string;
  /** What that file is called, for the link's own `download`. */
  file?: string;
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
                // A file is the link itself (`MenuAction.href`): the item
                // hands its behaviour to the anchor rather than wrapping
                // one, so the thing the pointer is on is the thing that
                // downloads. An entry that cannot be chosen is never a link
                // - an anchor with no href is not reachable by keyboard.
                asChild={!!entry.href && !entry.disabled}
                className={entry.href && !entry.disabled ? undefined : cx('ctx-menu-item', entry.danger && 'danger')}
                disabled={entry.disabled}
                onSelect={entry.onSelect}
              >
                {entry.href && !entry.disabled ? (
                  <a
                    className={cx('ctx-menu-item', entry.danger && 'danger')}
                    href={entry.href}
                    download={entry.file}
                    // The response is an attachment; nothing of this page
                    // has any business being reachable from whatever
                    // answers.
                    rel="noopener"
                  >
                    <span className="ctx-menu-icon" aria-hidden="true">
                      {entry.icon}
                    </span>
                    {entry.label}
                  </a>
                ) : (
                  <>
                    <span className="ctx-menu-icon" aria-hidden="true">
                      {entry.icon}
                    </span>
                    {entry.label}
                  </>
                )}
              </Menu.Item>
            ),
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
