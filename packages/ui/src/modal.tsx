/* Dialogs (§B4 Modal), on Radix for focus trapping, Escape and focus return.
 *
 * Footer order is the same everywhere: an optional secondary action on the
 * left (`footLeft`), then Cancel/Close, then the primary action last. */

import * as Dialog from '@radix-ui/react-dialog';
import { useState, type ReactNode } from 'react';

import { Button, cx } from './components';
import { CloseIcon } from './icons';

export type ModalSize = 'default' | 'large' | 'wide';

export interface ModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  children: ReactNode;
  /** Right-aligned footer content: Cancel/Close then the primary action. */
  foot?: ReactNode;
  /** A secondary action pinned to the footer's left. */
  footLeft?: ReactNode;
  size?: ModalSize;
  /** Read by screen readers; defaults to none (the title carries it). */
  description?: string;
}

/* Where the keyboard lands when the dialog opens. Radix focuses the first
 * tabbable child, which is the close button, so every dialog used to open
 * with a focus ring drawn around the way out - the one thing nobody came
 * here to do. A dialog that marks a control `data-autofocus` gets the
 * keyboard there instead, and the ring then sits on the task. */
function focusTheTask(event: Event, node: HTMLElement | null) {
  const wanted = node?.querySelector<HTMLElement>('[data-autofocus]');
  if (!wanted) return;
  event.preventDefault();
  wanted.focus();
}

export function Modal({
  open,
  onOpenChange,
  title,
  children,
  foot,
  footLeft,
  size = 'default',
  description,
}: ModalProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay show">
          <Dialog.Content
            className={cx('modal-box', size !== 'default' && `modal-${size}`)}
            onOpenAutoFocus={(e) => focusTheTask(e, e.currentTarget as HTMLElement)}
            // Without a description, say so explicitly (Radix warns otherwise).
            {...(description ? {} : { 'aria-describedby': undefined })}
          >
            <div className="modal-head">
              <Dialog.Title asChild>
                <h2>{title}</h2>
              </Dialog.Title>
              <Dialog.Close className="icon-btn" aria-label="Close" title="Close">
                <CloseIcon size={17} />
              </Dialog.Close>
            </div>
            {description && <Dialog.Description className="visually-hidden">{description}</Dialog.Description>}
            <div className="modal-body">{children}</div>
            {(foot || footLeft) && (
              <div className="modal-foot">
                {footLeft && <div className="foot-left">{footLeft}</div>}
                {foot}
              </div>
            )}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export interface ConfirmProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  /** May throw: the dialog stays open and the caller reports the error. */
  onConfirm: () => Promise<unknown> | unknown;
}

export function ConfirmModal({ open, onOpenChange, title, children, confirmLabel, danger, onConfirm }: ConfirmProps) {
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setBusy(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch {
      /* the caller has already shown the error */
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      foot={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={confirm} disabled={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className="confirm-message">{children}</p>
    </Modal>
  );
}
