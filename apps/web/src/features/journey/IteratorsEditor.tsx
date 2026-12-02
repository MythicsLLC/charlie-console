/* The Iterators table: as many counts as this component's extract needs, each
 * one a label, the attribute whose value decides, the values that move it on,
 * and the attributes that start it again.
 *
 * A person's rows are not each a thing of their own. One worker's five rows
 * can be three work relationships with assignment changes inside them, and
 * nothing in the sheet says so but the action each row carries - under
 * whatever name the customer's extract gives it, in whatever column that tab
 * happens to use. `{Iterator}` in a source key was the row's position and
 * nothing else, so `{PersonNumber}_{Iterator}` gave that worker five keys,
 * five things, where Fusion holds three.
 *
 * So nothing here is assumed. The label is the analyst's, and it is how a
 * source key names the count: `{Iterator:Relationship}`. The attribute is
 * chosen from the ones this component loads, because one tab writes
 * ActionCode and the next writes ACTION_TYPE. The values are the customer's
 * own codes, as their extract spells them. And what the count starts again
 * for is chosen the same way, from the same attributes, because that was the
 * last thing in here that was assumed: it was the person number, looked for
 * under two names the code carried. A count of anything a person does not
 * have one of per career had nowhere to say so, and a tab with no person
 * column had no answer at all.
 *
 * Three answers mean more than they say:
 *   - **No values** counts every change of the attribute instead, which is
 *     the only answer anybody can give for a column of assignment numbers.
 *   - **No attribute** counts nothing: the row is a label waiting for the
 *     rest of itself, and the transform says so rather than filling keys from
 *     it quietly.
 *   - **Nothing to start it again** counts once down the whole tab. That is
 *     a real answer for a sheet of one row per thing and a mistake on a sheet
 *     of careers, so it is said on the row and said again in the transform's
 *     notes.
 *
 * More than one attribute in the reset dropdown is a combination, not a list
 * of alternatives: PersonNumber with LegalEmployer gives each person a count
 * of their own inside each legal employer.
 */

import { Button, CheckMenu, EmptyNote, IconButton, Modal, useToast } from '@charlie/ui';
import { useState } from 'react';

import { type Attribute, type IteratorRow, iteratorToken, sameLabel, valuesOf } from '../../api/journey';
import { plural } from '../../lib/format';
import { SaveLine } from '../../lib/SaveLine';
import { useAutosave } from '../../lib/useAutosave';

/** One row as it is being typed. `values` is the box's own text, not the list
 *  it parses to: a comma typed before the next code is halfway through an
 *  answer, and re-rendering it as a parsed list would eat it. `resetOn` is
 *  the list itself - a checkbox is the whole of its own answer, so there is
 *  no half-typed state of one to keep. */
interface Draft {
  label: string;
  attribute: string;
  values: string;
  resetOn: string[];
}

const drafted = (rows: IteratorRow[]): Draft[] =>
  rows.map((r) => ({
    label: r.label,
    attribute: r.attribute,
    values: r.values.join(', '),
    resetOn: [...(r.resetOn ?? [])],
  }));

/** What goes to the server: the rows that have a name, because a label is how
 *  a source key finds one. A row still being filled in is kept on screen and
 *  left out of the answer. */
const parsed = (drafts: Draft[]): IteratorRow[] =>
  drafts
    .filter((d) => d.label.trim())
    .map((d) => ({
      label: d.label.trim().replace(/\s+/g, ' '),
      attribute: d.attribute.trim(),
      values: valuesOf(d.values),
      resetOn: [...d.resetOn],
    }));

/** The first label that names two rows, or "". The server refuses it, and so
 *  does this: a source key names one iterator by its label, so one label has
 *  to name one iterator. */
function doubled(rows: IteratorRow[]): string {
  for (let i = 0; i < rows.length; i += 1) {
    if (rows.slice(0, i).some((r) => sameLabel(r.label, rows[i]!.label))) return rows[i]!.label;
  }
  return '';
}

export function IteratorsEditor({
  component,
  attributes,
  initial,
  onSave,
  onClose,
}: {
  component: string;
  attributes: Attribute[];
  initial: IteratorRow[];
  onSave: (rows: IteratorRow[]) => Promise<unknown>;
  onClose: () => void;
}) {
  const toast = useToast();
  const [drafts, setDrafts] = useState<Draft[]>(() => drafted(initial));
  /* Each field is the whole of one answer, so the table writes as each one is
     left. The whole table goes every time - a row taken out of it has to be
     able to go, and there is no patch to a list that says "this one is
     gone". */
  const auto = useAutosave({ initial, save: onSave });
  const write = (next: Draft[]) => {
    const rows = parsed(next);
    const twice = doubled(rows);
    // Said here rather than let through to the server's own refusal: the box
    // somebody is looking at is the one that can be corrected.
    if (twice) return toast(`Two iterators are both called ${twice}`);
    auto.flush(rows);
  };
  const set = (at: number, field: keyof Draft, value: string | string[]) =>
    setDrafts(drafts.map((d, i) => (i === at ? { ...d, [field]: value } : d)));
  const remove = (at: number) => {
    const next = drafts.filter((_, i) => i !== at);
    setDrafts(next);
    write(next);
  };
  const add = () => setDrafts([...drafts, { label: '', attribute: '', values: '', resetOn: [] }]);

  const close = () => {
    write(drafts);
    onClose();
  };
  const named = parsed(drafts);
  /* The attributes offered as something to start a count again on: the ones
     this component loads, each with its own name. An answer given against an
     attribute the component has since stopped carrying is still the answer on
     file, so it is offered too and says what it is - the same way the Counts
     on column keeps one. */
  const options = (chosen: string[]) => [
    ...attributes.map((a) => ({ value: a.name })),
    ...chosen
      .filter((name) => !attributes.some((a) => a.name === name))
      .map((name) => ({ value: name, note: `not an attribute of ${component}` })),
  ];

  return (
    <Modal
      open
      size="large"
      onOpenChange={(open) => !open && close()}
      title={`Iterators — ${component}`}
      footLeft={
        <span className="foot-said">
          <span className="dim">{plural(named.length, 'iterator')}</span>
          <SaveLine state={auto.state} idle="Saves as you leave each field" />
        </span>
      }
      foot={
        <Button variant="primary" onClick={close}>
          Done
        </Button>
      }
    >
      <p className="pick-intro">
        A count of its own for each thing {component} holds more than one of per person — a work relationship, an
        assignment, a salary. Name it, say which attribute decides it, list the values that move it on, and tick what
        starts it again at 1; a source key then names it as <span className="mono">{'{Iterator:Label}'}</span>. Tick
        more than one and it is the combination that starts it again, so PersonNumber with LegalEmployer gives each
        person a count of their own inside each legal employer.
      </p>
      {drafts.length === 0 ? (
        <EmptyNote>
          No iterators. <span className="mono">{'{Iterator}'}</span> on its own is the row&apos;s position in the sheet,
          which is what it has always been.
        </EmptyNote>
      ) : (
        <table className="iter-table">
          <thead>
            <tr>
              <th scope="col">Label</th>
              <th scope="col">Counts on</th>
              <th scope="col">Moves on at these values</th>
              <th scope="col">Starts again at 1 on</th>
              <th scope="col">
                <span className="visually-hidden">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {drafts.map((row, i) => {
              /* Named by what it is called as soon as it is called anything,
                 so a screen reader and a test both read the row rather than
                 its position in a list that moves. */
              const who = row.label.trim() || `iterator ${i + 1}`;
              return (
                <tr key={i}>
                  <td data-label="Label">
                    <input
                      aria-label={`Label for iterator ${i + 1}`}
                      value={row.label}
                      placeholder="Relationship"
                      onChange={(e) => set(i, 'label', e.target.value)}
                      onBlur={() => write(drafts)}
                    />
                  </td>
                  <td data-label="Counts on">
                    <select
                      aria-label={`Attribute for ${who}`}
                      value={row.attribute}
                      onChange={(e) => {
                        const next = drafts.map((d, at) => (at === i ? { ...d, attribute: e.target.value } : d));
                        setDrafts(next);
                        write(next);
                      }}
                    >
                      <option value="">Choose an attribute…</option>
                      {/* An attribute chosen before the component stopped
                          carrying it is still the answer on file, so it stays
                          on the list and says what it is rather than
                          disappearing into "Choose an attribute". */}
                      {row.attribute && !attributes.some((a) => a.name === row.attribute) && (
                        <option value={row.attribute}>
                          {row.attribute} — not an attribute of {component}
                        </option>
                      )}
                      {attributes.map((a) => (
                        <option key={a.id} value={a.name}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td data-label="Moves on at these values">
                    <input
                      aria-label={`Values for ${who}`}
                      value={row.values}
                      placeholder="REHIRE, GLB_XFER"
                      onChange={(e) => set(i, 'values', e.target.value)}
                      onBlur={() => write(drafts)}
                    />
                    {!row.values.trim() && (
                      <div className="field-hint">Empty: counts every change of {row.attribute || 'the column'}</div>
                    )}
                  </td>
                  {/* Beside the values rather than under them: the two
                      together are what the count does - this moves it on,
                      that starts it over - and reading one without the other
                      tells you half of it. Written as the dropdown closes,
                      not as each box is ticked, because a combination is
                      picked a box at a time and each write clears the
                      transformed file. */}
                  <td data-label="Starts again at 1 on">
                    <CheckMenu
                      label={`Starts ${who} again at 1 on`}
                      options={options(row.resetOn)}
                      chosen={row.resetOn}
                      // Short, because the line under it is where what
                      // nothing means is said; the two together said it
                      // twice.
                      placeholder="Nothing"
                      filterLabel={`Filter attributes for ${who}`}
                      empty={`${component} loads no attributes to start it again on.`}
                      onChange={(values) => set(i, 'resetOn', values)}
                      onClosed={() => write(drafts)}
                    />
                    {row.resetOn.length === 0 && (
                      <div className="field-hint">Nothing ticked: counts once down the whole sheet</div>
                    )}
                  </td>
                  <td>
                    <IconButton className="icon-btn-sm" label={`Remove ${who}`} onClick={() => remove(i)}>
                      ✕
                    </IconButton>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="iter-add">
        <Button size="sm" onClick={add}>
          + Add an iterator
        </Button>
      </div>
      {named.length > 0 && (
        <>
          <div className="field-hint hint-gap">Name these in a source key:</div>
          <div className="src-key-chips iter-tokens">
            {named.map((row) => (
              <span className="chip chip-success mono" key={row.label}>
                {iteratorToken(row.label)}
              </span>
            ))}
          </div>
        </>
      )}
      {named.length > 0 && (
        <p className="field-hint hint-gap">
          More than one value for the same thing is fine — separate them with commas; case and spacing do not matter.
          Changing the table clears the transformed file, because every key built from a count was filled by the old
          answer. The transform says which column it read each one in, which listed values the sheet never held, and
          what it could not start a count again on.
        </p>
      )}
    </Modal>
  );
}
