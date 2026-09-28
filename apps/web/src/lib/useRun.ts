/* Run an action and report it: the toast repeats the verb of the button
 * that caused it (§B5), and a failure shows the server's own message. */

import { useToast } from '@charlie/ui';
import { useCallback } from 'react';

import { errorText } from './format';

export function useRun() {
  const toast = useToast();
  return useCallback(
    async <T>(work: () => Promise<T>, success?: string | ((result: T) => string)): Promise<T> => {
      try {
        const result = await work();
        if (success) toast(typeof success === 'function' ? success(result) : success);
        return result;
      } catch (err) {
        toast(errorText(err), 'error');
        throw err;
      }
    },
    [toast],
  );
}

/** For event handlers that don't care about the outcome beyond the toast. */
export function quietly(promise: Promise<unknown>): void {
  promise.catch(() => {
    /* already reported by useRun */
  });
}
