/* Run an action and report it: the toast repeats the verb of the button
 * that caused it (§B5), and a failure shows the server's own message.
 *
 * A call that Oracle, or a long piece of staging work, keeps the console
 * waiting on gets `pending` as well: the toast still says what happened at
 * the end, but between the click and the answer nothing said anything - least
 * of all after the page that made the call was left behind. `pending` puts it
 * on the island (`app/island.ts`), which no page change takes down. */

import { useToast } from '@charlie/ui';
import { useCallback } from 'react';

import { errorText } from './format';
import { beginWork, endWork } from './liveWork';

export interface Pending {
  /** Unique while it runs: `validate:12`, `pod-test:3`. */
  key: string;
  /** What is being waited for: "Validating Worker". */
  title: string;
  /** The line under it: the pod, the workspace - whatever locates it. */
  detail?: string;
}

export function useRun() {
  const toast = useToast();
  return useCallback(
    async <T>(
      work: () => Promise<T>,
      success?: string | ((result: T) => string),
      /** Long enough to be worth watching from another page. */
      pending?: Pending,
    ): Promise<T> => {
      // Where the island goes back to: read off the browser rather than the
      // router, so that every caller keeps working without one.
      if (pending)
        beginWork({
          key: pending.key,
          title: pending.title,
          detail: pending.detail ?? '',
          where: `${location.pathname}${location.search}${location.hash}`,
          uploadId: null,
        });
      try {
        const result = await work();
        if (success) toast(typeof success === 'function' ? success(result) : success);
        return result;
      } catch (err) {
        toast(errorText(err), 'error');
        throw err;
      } finally {
        // The outcome is the toast's to report, so the island simply stops:
        // one answer in one place, wherever the person is standing.
        if (pending) endWork(pending.key);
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
