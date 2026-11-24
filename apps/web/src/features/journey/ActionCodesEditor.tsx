/* What this customer calls each of the four events a worker's history is made
 * of, and where each component reads them - which is what {Iterator} counts.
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
 * different programs. The words are the workspace's - one extract is written
 * by one legacy system, so a hire is the same word on every tab of it - and
 * where they are read is each component's own: Worker carries ActionCode and
 * PersonNumber, Assignment counts per AssignmentNumber, and a customer's tab
 * can call either column something else
 * (apps/api/charlie/services/actions.py).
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
  assignmentChange: codes.assignmentChange.join(', '),
});

const parsed = (text: Text): ActionCodes => ({
  hire: codesOf(text.hire),
  rehire: codesOf(text.rehire),
  globalTransfer: codesOf(text.globalTransfer),
  assignmentChange: codesOf(text.assignmentChange),
});

/* The two columns, as the dialog asks for them. The usual names are the
 * server's (`services/actions`), said here only to name what "Automatic"
 * does - what it actually found is in the transform's notes. */
const COLUMNS: { id: keyof ActionColumns; label: string; said: string; usual: string }[] = [
  {
    id: 'action',
    label: 'Action column',
    said: 'where each row says what it is',
    usual: 'ActionCode',
  },
  {
    id: 'countBy',
    label: 'Count per',
    said: 'the count starts again for each of these',
    usual: 'PersonNumber',
  },
];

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

  const pick = (id: keyof ActionColumns, value: string) => {
    const next = { ...columns, [id]: value };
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
        What this customer&apos;s extract writes for each event. <b>Hire</b>, <b>Rehire</b> and <b>Global transfer</b>{' '}
        each open a work relationship, so each one moves the count on; <b>Assignment change</b> happens inside the one
        it is already in, so the count stands. That count is what <span className="mono">{'{Iterator}'}</span> fills in
        a source key.
      </p>
      <div className="form-grid">
        <div className="form-section">
          <h3>The customer&apos;s words</h3>
          <p>Shared by every component of this workspace — one extract writes a hire the same way on every tab.</p>
        </div>
        {ACTION_EVENTS.map((event) => (
          <div className="form-field" key={event.id}>
            <label htmlFor={`action-${event.id}`}>
              {event.label}
              <span className="dim"> — {event.opens ? 'opens a relationship' : 'happens inside one'}</span>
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
            In {component} only. Left automatic, the usual names are looked for and the transform says what it used.
          </p>
        </div>
        {COLUMNS.map((pickable) => (
          <div className="form-field" key={pickable.id}>
            <label htmlFor={`column-${pickable.id}`}>
              {pickable.label}
              <span className="dim"> — {pickable.said}</span>
            </label>
            <select
              id={`column-${pickable.id}`}
              value={columns[pickable.id]}
              onChange={(e) => pick(pickable.id, e.target.value)}
            >
              <option value="">Automatic — {pickable.usual} and the like</option>
              {/* A column chosen before the component stopped carrying it is
                  still the answer on file, so it stays on the list and says
                  what it is rather than disappearing into "Automatic". */}
              {columns[pickable.id] && !attributes.some((a) => a.name === columns[pickable.id]) && (
                <option value={columns[pickable.id]}>
                  {columns[pickable.id]} — not an attribute of {component}
                </option>
              )}
              {attributes.map((a) => (
                <option key={a.id} value={a.name}>
                  {a.name}
                </option>
              ))}
            </select>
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
