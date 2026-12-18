/* One answer to a question a dialog asks.
 *
 * A row rather than a button in a line: each answer carries a sentence,
 * because the choice is only obvious to somebody who already knows what the
 * other one is. How a rule arrives (`RuleStart`) asks that way, which is
 * why the row is here rather than in it.
 *
 * Which file a tickful of rules leaves as was the other such question, and
 * is not a question any more: there are two files and no third, so they are
 * two links in the picked bar (`RuleTable`) instead of a dialog in front of
 * them.
 *
 * An answer that is a file is a real link, not a button that makes one.
 * Every download in the console is an `<a href download>` where it can be:
 * the browser fetches it with the session cookie and shows its own
 * progress, and - the reason it matters here - a managed browser weighs a
 * link the person clicked differently from an anchor a script made,
 * clicked and threw away. The dialog is a question, so its answers can be
 * links; there is no reason to make one at arm's length.
 */

export function Choice({
  glyph,
  label,
  note,
  autofocus,
  disabled,
  href,
  file,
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
  /** Where the file is, when this answer is one. The row is then a link and
   *  `onPick` is what the page does besides - closing the dialog. */
  href?: string;
  /** What that file is called. The browser prefers a same-origin link's own
   *  name to the header, so a header dropped in between cannot leave the
   *  file named after the URL. */
  file?: string;
  onPick: () => void;
}) {
  const inside = (
    <>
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
    </>
  );
  // A link that cannot be taken is not a link: an anchor with no href is
  // not reachable by keyboard, so the row goes back to being a button and
  // says why on itself.
  if (href && !disabled) {
    return (
      <a
        className="pick-choice"
        href={href}
        download={file}
        // Nothing of this page is handed to whatever answers: the response
        // is an attachment, but a target that could reach `window.opener`
        // has no reason to exist here.
        rel="noopener"
        data-autofocus={autofocus || undefined}
        onClick={onPick}
      >
        {inside}
      </a>
    );
  }
  return (
    <button
      type="button"
      className="pick-choice"
      data-autofocus={autofocus || undefined}
      disabled={!!disabled}
      title={disabled || undefined}
      onClick={onPick}
    >
      {inside}
    </button>
  );
}
