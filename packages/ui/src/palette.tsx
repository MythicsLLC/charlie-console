/* The shell the console's search opens in: the mockup's command palette.
 *
 * Only the box. What goes in it - the input, the list of answers, the row of
 * keys along the bottom - belongs to whoever opened it, the same way the rule
 * list's markup lives in the app and its CSS lives here.
 *
 * On Radix Dialog, like the Modal: focus goes in and comes back, Escape
 * closes, and the page behind it is inert while it is open. Unlike the Modal
 * it carries no title bar and no footer of its own - a palette is a box you
 * type into, and a heading above the box would be one more thing to read
 * before typing.
 */

import * as Dialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';

export function Palette({
  open,
  onOpenChange,
  label,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What this palette is for. Read out in place of a visible heading. */
  label: string;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="palette-overlay">
          <Dialog.Content className="palette" aria-describedby={undefined}>
            <Dialog.Title className="visually-hidden">{label}</Dialog.Title>
            {children}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
