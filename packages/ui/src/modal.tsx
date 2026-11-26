/* Dialogs (§B4 Modal), on Radix for focus trapping, Escape and focus return.
 *
 * Footer order is the same everywhere: an optional secondary action on the
 * left (`footLeft`), then Cancel/Close, then the primary action last. */

import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useState, type ReactNode } from 'react';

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

/* Whether the body has content out of sight above or below, so the head and
 * the foot can cast a shadow over it and a row cut in half by the footer
 * reads as a list that continues rather than a list that stops. CSS alone
 * cannot ask a scroll container where it is: the background scroll-shadow
 * trick paints under the text, which is exactly where it is not needed.
 *
 * It takes the element and not a ref to it. Radix mounts the dialog's
 * content in a render of its own, after the one where `open` became true -
 * so a ref object handed to the body was still empty every time this ran,
 * and nothing re-rendered Modal afterwards to look again. The shadows never
 * appeared, which is a thing nobody misses; what showed it up was that the
 * body of a dialog with no control in it (the keyboard reference) could not
 * be reached by keyboard at all, and knowing it scrolls is what says so. */
function useScrollEdges(el: HTMLDivElement | null): { above: boolean; below: boolean } {
  const [edges, setEdges] = useState({ above: false, below: false });
  useEffect(() => {
    if (!el) return;
    const read = () => {
      const room = el.scrollHeight - el.clientHeight;
      const next = { above: el.scrollTop > 1, below: room > 1 && el.scrollTop < room - 1 };
      // Same answer, same object: this effect runs after every render, so a
      // fresh object here would re-render, re-run it, and never stop.
      setEdges((prev) => (prev.above === next.above && prev.below === next.below ? prev : next));
    };
    read();
    el.addEventListener('scroll', read, { passive: true });
    // The content grows and shrinks under it - a file is chosen, a preview
    // lands, an error appears - so the edges are re-read on resize too.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    observer?.observe(el);
    for (const child of Array.from(el.children)) observer?.observe(child);
    return () => {
      el.removeEventListener('scroll', read);
      observer?.disconnect();
    };
  });
  return edges;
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
  // State, not a ref: the body arrives later than this render (above), and
  // a ref would not say so.
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const edges = useScrollEdges(body);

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
            <div className={cx('modal-head', edges.above && 'is-over-content')}>
              <Dialog.Title asChild>
                <h2>{title}</h2>
              </Dialog.Title>
              <Dialog.Close className="icon-btn" aria-label="Close" title="Close">
                <CloseIcon size={17} />
              </Dialog.Close>
            </div>
            {description && <Dialog.Description className="visually-hidden">{description}</Dialog.Description>}
            {/* A body with more in it than fits is a scrolling region, and a
                dialog that is all text - the keyboard reference, a long
                explanation - has nothing in it to tab to, so there is no way
                to reach the scroll from the keyboard at all (axe:
                scrollable-region-focusable). Focusable only while it
                actually scrolls, so dialogs that fit are not given a stop in
                the tab order that does nothing. */}
            <div
              className="modal-body"
              ref={setBody}
              tabIndex={edges.above || edges.below ? 0 : undefined}
              role={edges.above || edges.below ? 'group' : undefined}
            >
              {children}
            </div>
            {(foot || footLeft) && (
              <div className={cx('modal-foot', edges.below && 'is-over-content')}>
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
