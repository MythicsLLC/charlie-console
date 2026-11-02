/* What a form that saves itself says about it, in the dialog's footer.
 *
 * A form with no Save button has to say where it stands, or "did that take?"
 * is a question nothing on screen answers. Four states and no more: it has
 * nothing to send, it is sending, it sent (and when), or it did not - with
 * the reason, whether that is the form's own ("a rule needs a name") or the
 * server's. */

import { cx } from '@charlie/ui';

import type { SaveState } from './useAutosave';

const clock = (at: Date): string =>
  `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;

export function SaveLine({ state, idle = 'Saves as you go' }: { state: SaveState; idle?: string }) {
  if (state.kind === 'clean') return <span className="save-line">{idle}</span>;
  if (state.kind === 'saving') return <span className="save-line is-busy">Saving…</span>;
  if (state.kind === 'saved') {
    return <span className="save-line is-saved">✓ Saved{state.at ? ` ${clock(state.at)}` : ''}</span>;
  }
  return (
    <span className={cx('save-line', state.kind === 'failed' ? 'is-failed' : 'is-blocked')}>
      Not saved{state.message ? `: ${state.message}` : ''}
    </span>
  );
}
