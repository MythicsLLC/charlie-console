/* The Iterators table: as many counts as this component's extract needs, each
 * one a label, the attribute whose value decides, and the values that move it
 * on.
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
 * own codes, as their extract spells them.
 *
 * Two answers mean more than they say:
 *   - **No values** counts every change of the attribute instead, which is
 *     the only answer anybody can give for a column of assignment numbers.
 *   - **No attribute** counts nothing: the row is a label waiting for the
 *     rest of itself, and the transform says so rather than filling keys from
 *     it quietly.
 *
 * What the count starts again for is never asked: it is the person number,
 * and the transform looks for it under the usual names.
 */

import { Button, EmptyNote, IconButton, Modal, useToast } from '@charlie/ui';
import { useState } from 'react';

import { type Attribute, type IteratorRow, iteratorToken, sameLabel, valuesOf } from '../../api/journey';
import { plural } from '../../lib/format';
import { SaveLine } from '../../lib/SaveLine';
import { useAutosave } from '../../lib/useAutosave';

/** One row as it is being typed. `values` is the box's own text, not the list
 *  it parses to: a comma typed before the next code is halfway through an
 *  answer, and re-rendering it as a parsed list would eat it. */
interface Draft {
  label: string;
  attribute: string;
  values: string;
}

const drafted = (rows: IteratorRow[]): Draft[] =>
  rows.map((r) => ({ label: r.label, attribute: r.attribute, values: r.values.join(', ') }));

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
  const set = (at: number, field: keyof Draft, value: string) =>
    setDrafts(drafts.map((d, i) => (i === at ? { ...d, [field]: value } : d)));
  const remove = (at: number) => {
    const next = drafts.filter((_, i) => i !== at);
    setDrafts(next);
    write(next);
  };
  const add = () => setDrafts([...drafts, { label: '', attribute: '', values: '' }]);

  const close = () => {
    write(drafts);
    onClose();
  };
  const named = parsed(drafts);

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
        assignment, a salary. Name it, say which attribute decides it, and list the values that move it on; a source key
        then names it as <span className="mono">{'{Iterator:Label}'}</span>. Every count starts again at 1 on each
        person&apos;s first row.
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
          answer. The transform says which column it read each one in, and which listed values the sheet never held.
        </p>
      )}
    </Modal>
  );
}
