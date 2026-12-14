/* One toast at a time, centred at the top (§B4 Toast). The message repeats
 * the verb of the button that caused it: "Generated Worker.dat". */

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { cx } from './components';

export type ToastKind = 'default' | 'success' | 'error';

type Show = (message: string, kind?: ToastKind) => void;

const ToastContext = createContext<Show | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ message: string; kind: ToastKind; visible: boolean }>({
    message: '',
    kind: 'default',
    visible: false,
  });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const show = useCallback<Show>((message, kind = 'default') => {
    clearTimeout(timer.current);
    setToast({ message, kind, visible: true });
    timer.current = setTimeout(() => setToast((t) => ({ ...t, visible: false })), kind === 'error' ? 4200 : 2600);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  const said = toast.visible ? toast.message : '';
  return (
    <ToastContext.Provider value={show}>
      {children}
      {/* What is seen. Faded out it is still on the page, so it is hidden
          from assistive technology rather than left holding the last
          message for anybody browsing the page to find. */}
      <div className={cx('toast', toast.visible && 'show', toast.kind !== 'default' && toast.kind)} aria-hidden="true">
        {toast.message}
      </div>

      {/* What is heard: one region, there from the start, so it is
          registered once and every message lands in a region that is
          already being watched. It used to be the visible toast itself,
          with a `role` that flipped between `status` and `alert` - a
          change several screen readers answer by dropping the region. The
          politeness moves instead, which is read when something is said
          rather than when the region is registered: an error interrupts,
          anything else waits its turn.

          No role at all, because it needs none: `aria-live` is the whole
          of what it is for, and a `status` landmark on every page of the
          console is one more thing in everybody's way. */}
      <div className="visually-hidden" aria-live={toast.kind === 'error' ? 'assertive' : 'polite'} aria-atomic="true">
        {said}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): Show {
  const show = useContext(ToastContext);
  if (!show) throw new Error('useToast must be used inside <ToastProvider>');
  return show;
}
