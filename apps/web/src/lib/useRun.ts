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

import { ApiError } from '../api/client';

import { errorText } from './format';
import { beginWork, endWork, settleWork } from './liveWork';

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
          follow: null,
        });
      try {
        const result = await work();
        const said = success ? (typeof success === 'function' ? success(result) : success) : '';
        if (said) toast(said);
        // The island said what was being waited for, so the island says how
        // it went: the same sentence the toast carries, where the person who
        // has been watching it for a minute is already looking. A call with
        // nothing to announce simply stops.
        if (pending) {
          if (said) settleWork(pending.key, { ok: true, message: said });
          else endWork(pending.key);
        }
        return result;
      } catch (err) {
        const message = errorText(err);
        // A failed call to the server is already in the console, with its
        // path (`api/client`); anything else that went wrong is put there here.
        if (!(err instanceof ApiError))
          console.error(`[Charlie] ${pending?.title ?? 'Action'} failed: ${message}`, err);
        toast(message, 'error');
        if (pending) settleWork(pending.key, { ok: false, message });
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
