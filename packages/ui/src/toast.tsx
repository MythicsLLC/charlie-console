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

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div
        className={cx('toast', toast.visible && 'show', toast.kind !== 'default' && toast.kind)}
        role={toast.kind === 'error' ? 'alert' : 'status'}
      >
        {toast.message}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): Show {
  const show = useContext(ToastContext);
  if (!show) throw new Error('useToast must be used inside <ToastProvider>');
  return show;
}
