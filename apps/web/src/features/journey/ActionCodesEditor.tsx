/* What this customer calls each of the five events a worker's history is made
 * of, and where each component reads them - which is what {Iterator} counts.
 *
 * A person's rows are not each a thing of their own. A rehire opens a work
 * relationship, an assignment change happens inside the one it is already in,
 * and a global transfer or a change of legal employer opens the next one.
 * {Iterator} was the row's position in the sheet and nothing else, so
 * {PersonNumber}_{Iterator} gave one worker's four rows four relationships
 * with one row in each - keys that identify nothing in Fusion.
 *
 * Three of the boxes move the count on: Rehire, Global transfer and Change
 * legal employer. Hire is asked for and moves nothing - a hire opens a
 * person's first relationship, which their first row is counted as whatever
 * its action says - because naming it is what keeps a hire off the list of
 * actions nobody named.
 *
 * What a hire is called is the customer's business: HIRE, NEW HIRE, HIRE_EMP,
 * or two codes for it because employees and contingent workers were added by
 * different programs. The words are the workspace's - one extract is written
 * by one legacy system, so a hire is the same word on every tab of it - and
 * which column holds the action is each component's own, because one tab
 * writes ActionCode and the next writes ACTION_TYPE. What the count starts
 * again for is never asked: it is the person number, on every component
 * (apps/api/charlie/services/actions.py).
 *
 * What the count cannot know, the transform says rather than leaving in the
 * keys: a row whose action cell is empty, a row with no person number, and a
 * person's rows held newest first - a sheet the count reads backwards,
 * because a row is numbered where the sheet put it.
 */

import { Button, Modal } from '@charlie/ui';
import { useState } from 'react';

import { ACTION_EVENTS, codesOf, type ActionCodes, type ActionColumns, type Attribute } from '../../api/journey';
import { SaveLine } from '../../lib/SaveLine';
import { useAutosave } from '../../lib/useAutosave';

type Text = Record<keyof ActionCodes, string>;

/** What the whole dialog holds: the workspace's words, and this component's
 *  two columns. One answer with two halves, so it saves as one. */
export interface Answer {
  codes: ActionCodes;
  columns: ActionColumns;
}

const typed = (codes: ActionCodes): Text => ({
  hire: codes.hire.join(', '),
  rehire: codes.rehire.join(', '),
  globalTransfer: codes.globalTransfer.join(', '),
  changeLegalEmployer: codes.changeLegalEmployer.join(', '),
  assignmentChange: codes.assignmentChange.join(', '),
});

const parsed = (text: Text): ActionCodes => ({
  hire: codesOf(text.hire),
  rehire: codesOf(text.rehire),
  globalTransfer: codesOf(text.globalTransfer),
  changeLegalEmployer: codesOf(text.changeLegalEmployer),
  assignmentChange: codesOf(text.assignmentChange),
});

export function ActionCodesEditor({
  component,
  attributes,
  initial,
  onSave,
  onClose,
}: {
  component: string;
  attributes: Attribute[];
  initial: Answer;
  onSave: (answer: Answer) => Promise<unknown>;
  onClose: () => void;
}) {
  const [text, setText] = useState<Text>(typed(initial.codes));
  const [columns, setColumns] = useState<ActionColumns>(initial.columns);
  /* Each field is the whole of one answer, so it writes as it is left; the
     four words go together, because a workspace that has had a code taken
     out of every box has been told it has none. */
  const auto = useAutosave({ initial, save: onSave });
  const write = (nextText: Text, nextColumns: ActionColumns) =>
    auto.flush({ codes: parsed(nextText), columns: nextColumns });

  const pick = (action: string) => {
    const next = { ...columns, action };
    setColumns(next);
    write(text, next);
  };

  const close = () => {
    write(text, columns);
    onClose();
  };

  return (
    <Modal
      open
      size="large"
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
        What this customer&apos;s extract writes for each event. <b>Rehire</b>, <b>Global transfer</b> and{' '}
        <b>Change legal employer</b> each open the next work relationship, so each one moves the count on;{' '}
        <b>Assignment change</b> happens inside the one it is already in, and <b>Hire</b> opens a person&apos;s first.
        That count is what <span className="mono">{'{Iterator}'}</span> fills in a source key.
      </p>
      <div className="form-grid three-up">
        <div className="form-section">
          <h3>The customer&apos;s words</h3>
          <p>Shared by every component of this workspace — one extract writes a hire the same way on every tab.</p>
        </div>
        {ACTION_EVENTS.map((event) => (
          <div className="form-field" key={event.id}>
            <label htmlFor={`action-${event.id}`}>
              {event.label}
              <span className="dim"> — {event.does}</span>
            </label>
            <input
              id={`action-${event.id}`}
              value={text[event.id]}
              placeholder={event.eg}
              onChange={(e) => setText({ ...text, [event.id]: e.target.value })}
              onBlur={() => write(text, columns)}
            />
          </div>
        ))}
        <div className="form-section">
          <h3>Where to read them</h3>
          <p>
            In {component} only. Left automatic, the usual names are looked for and the transform says what it used. The
            count starts again for each PersonNumber, on every component.
          </p>
        </div>
        <div className="form-field">
          <label htmlFor="column-action">
            Action column
            <span className="dim"> — where each row says what it is</span>
          </label>
          <select id="column-action" value={columns.action} onChange={(e) => pick(e.target.value)}>
            <option value="">Automatic — ActionCode and the like</option>
            {/* A column chosen before the component stopped carrying it is
                still the answer on file, so it stays on the list and says
                what it is rather than disappearing into "Automatic". */}
            {columns.action && !attributes.some((a) => a.name === columns.action) && (
              <option value={columns.action}>
                {columns.action} — not an attribute of {component}
              </option>
            )}
            {attributes.map((a) => (
              <option key={a.id} value={a.name}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p className="field-hint hint-gap">
        More than one word for the same event is fine — separate them with commas; case does not matter. A person&apos;s
        first row counts as 1 whatever it says, so naming the hire moves no count — it keeps a hire off the list of
        actions nobody named, which the transform reports along with where it read them.
      </p>
      {/* The one thing about the count that is the sheet's business rather
          than this dialog's, said here because here is where somebody is
          thinking about it. The transform reports it per person by effective
          date rather than letting the keys stand. */}
      <p className="field-hint">
        The count follows the sheet: each person&apos;s rows are counted in the order their tab holds them, oldest
        first. A tab sorted newest first numbers a career backwards, and the transform says so by effective date — as it
        says which rows carried no action and which carried no person number.
      </p>
    </Modal>
  );
}
