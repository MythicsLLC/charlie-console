/* Which way a rule is arriving.
 *
 * There are two, and they are not variations of one thing: a rule is either
 * written here - component, query, what a finding means - or it comes in
 * from a file somebody wrote it in another console. The header used to offer
 * both at once, "Import" beside "+ New rule", which put the rarer of the two
 * permanently in front of everybody and still left the common question
 * ("where do rules come from?") answered in two places.
 *
 * So there is one way in, and it asks. The question is cheap to answer -
 * two lines, one keystroke, Escape to leave - and it is the only place in
 * the library where both answers are side by side, which is where somebody
 * who has a file in their downloads folder will actually find out they can
 * use it.
 */

import { Button, Modal } from '@charlie/ui';

/** How the rule is arriving: written in the editor, or read from a file. */
export type RuleStartHow = 'write' | 'file';

export function RuleStart({ onPick, onClose }: { onPick: (how: RuleStartHow) => void; onClose: () => void }) {
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title="Add a rule"
      foot={<Button onClick={onClose}>Cancel</Button>}
    >
      <div className="rule-start">
        <Choice
          glyph="✎"
          label="Write it here"
          autofocus
          onPick={() => onPick('write')}
          note="Choose what it runs against, write the query - or describe the check and let Claude write the SQL - and say what a finding means."
        />
        <Choice
          glyph="⭱"
          label="Import from a file"
          onPick={() => onPick('file')}
          note="A .json file of rules exported from a Charlie console, whole: the query, its bind variables, the reason each finding shows, and what happens to the record. You see what every rule in it would do before anything is created."
        />
      </div>
    </Modal>
  );
}

function Choice({
  glyph,
  label,
  note,
  autofocus,
  onPick,
}: {
  glyph: string;
  label: string;
  note: string;
  autofocus?: boolean;
  onPick: () => void;
}) {
  return (
    <button type="button" className="rule-start-choice" data-autofocus={autofocus || undefined} onClick={onPick}>
      <span className="rule-start-glyph" aria-hidden="true">
        {glyph}
      </span>
      <span className="rule-start-text">
        <b>{label}</b>
        <span>{note}</span>
      </span>
      <span className="rule-start-go" aria-hidden="true">
        ›
      </span>
    </button>
  );
}
