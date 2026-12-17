/* One answer to a question a dialog asks.
 *
 * A row rather than a button in a line: each answer carries a sentence,
 * because the choice is only obvious to somebody who already knows what the
 * other one is. Two dialogs ask that way - how a rule arrives (`RuleStart`)
 * and which file a tickful of them leaves as (`RuleExport`) - so the row is
 * here rather than in either of them.
 */

export function Choice({
  glyph,
  label,
  note,
  autofocus,
  disabled,
  onPick,
}: {
  glyph: string;
  label: string;
  note: string;
  autofocus?: boolean;
  /** Why it cannot be taken, where it cannot: said on the row rather than
   *  hidden, so a choice that is missing is never a choice nobody knew
   *  about. */
  disabled?: string;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      className="pick-choice"
      data-autofocus={autofocus || undefined}
      disabled={!!disabled}
      title={disabled || undefined}
      onClick={onPick}
    >
      <span className="pick-choice-glyph" aria-hidden="true">
        {glyph}
      </span>
      <span className="pick-choice-text">
        <b>{label}</b>
        <span>{disabled || note}</span>
      </span>
      <span className="pick-choice-go" aria-hidden="true">
        ›
      </span>
    </button>
  );
}
