/* What this customer calls each of the four events a worker's history is made
 * of, and so what {Iterator} counts.
 *
 * A person's rows are not each a thing of their own. A hire opens a work
 * relationship, an assignment change happens inside the one it is already in,
 * and a global transfer opens the next one. {Iterator} was the row's position
 * in the sheet and nothing else, so {PersonNumber}_{Iterator} gave one
 * worker's four rows four relationships with one row in each - keys that
 * identify nothing in Fusion.
 *
 * What a hire is called is the customer's business: HIRE, NEW HIRE, HIRE_EMP,
 * or two codes for it because employees and contingent workers were added by
 * different programs. So it is typed here, per component, and the count
 * follows from the answer (apps/api/charlie/services/actions.py).
 */

import { Button, Modal } from '@charlie/ui';
import { useState } from 'react';

import { ACTION_EVENTS, codesOf, type ActionCodes } from '../../api/journey';
import { SaveLine } from '../../lib/SaveLine';
import { useAutosave } from '../../lib/useAutosave';

type Text = Record<keyof ActionCodes, string>;

const typed = (codes: ActionCodes): Text => ({
  hire: codes.hire.join(', '),
  rehire: codes.rehire.join(', '),
  globalTransfer: codes.globalTransfer.join(', '),
  assignmentChange: codes.assignmentChange.join(', '),
});

const parsed = (text: Text): ActionCodes => ({
  hire: codesOf(text.hire),
  rehire: codesOf(text.rehire),
  globalTransfer: codesOf(text.globalTransfer),
  assignmentChange: codesOf(text.assignmentChange),
});

export function ActionCodesEditor({
  component,
  initial,
  onSave,
  onClose,
}: {
  component: string;
  initial: ActionCodes;
  onSave: (codes: ActionCodes) => Promise<unknown>;
  onClose: () => void;
}) {
  const [text, setText] = useState<Text>(typed(initial));
  /* Each field is the whole of one answer, so it writes as it is left; the
     four are sent together, because a component that has had a code taken
     out of every box has been told it has none. */
  const auto = useAutosave({ initial, save: onSave });
  const write = (next: Text) => auto.flush(parsed(next));

  const close = () => {
    write(text);
    onClose();
  };

  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      title={`Action codes — ${component}`}
      footLeft={<SaveLine state={auto.state} idle="Saves as you leave each field" />}
      foot={
        <Button variant="primary" onClick={close}>
          Done
        </Button>
      }
    >
      <p className="pick-intro">
        What this customer&apos;s extract writes for each event. <b>Hire</b>, <b>Rehire</b> and <b>Global transfer</b>{' '}
        each open a work relationship, so each one moves the count on; <b>Assignment change</b> happens inside the one
        it is already in, so the count stands. That count is what <span className="mono">{'{Iterator}'}</span> fills in
        a source key — per person, read from this component&apos;s <span className="mono">ActionCode</span>.
      </p>
      <div className="form-grid">
        {ACTION_EVENTS.map((event) => (
          <div className="form-field full" key={event.id}>
            <label htmlFor={`action-${event.id}`}>
              {event.label}
              <span className="dim"> — {event.opens ? 'opens a relationship' : 'happens inside one'}</span>
            </label>
            <input
              id={`action-${event.id}`}
              value={text[event.id]}
              placeholder={event.eg}
              onChange={(e) => setText({ ...text, [event.id]: e.target.value })}
              onBlur={() => write(text)}
            />
          </div>
        ))}
      </div>
      <p className="field-hint hint-gap">
        More than one word for the same event is fine — separate them with commas; case does not matter. An action
        nobody names is counted inside the relationship its row belongs to, and the transform reports it.
      </p>
    </Modal>
  );
}
