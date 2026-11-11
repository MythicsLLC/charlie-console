/* The columns a customer's workbook has that the golden template has not,
 * and what this workspace does with each.
 *
 * The template is the HDL shape: its METADATA line is every attribute HDL
 * will take. A customer's sheet routinely holds more than that - an
 * instance's own descriptive segments, filled in columns of the customer's
 * naming - and such a column has nowhere to go in the file, or in this
 * workspace's staging table. That is what the fifteen reserved slots are
 * for, and this is where a column is put in one.
 *
 * They are found, not configured: the sheet says what it holds, the
 * workspace says what it loads, and the difference is this list. All anybody
 * chooses here is which slot carries which column, and what its values mean
 * - the slot itself is text for every workspace, so the type is this
 * workspace's reading of the values, which the transform formats by.
 */

import { Button, EmptyNote, Loading, Modal, Tag } from '@charlie/ui';
import { useState } from 'react';

import { useFlexfields, useJourneyActions, type Flexfield, type FlexType } from '../../api/journey';
import { plural } from '../../lib/format';
import { SaveLine } from '../../lib/SaveLine';
import { useAutosave } from '../../lib/useAutosave';

/** What a column's values are read as, and so what the staging table holds.
 *
 *  The slot itself is `varchar(240)` in every workspace - a rule written
 *  against `flex3` has to find the same shape wherever it runs - so the type
 *  says how to read the customer's text, not how wide the column is. Each
 *  one is converted on the way in and stored in one shape, so a rule can
 *  compare it: a date becomes YYYY/MM/DD, a number loses its thousands
 *  separators, a flag becomes Y or N. A value that will not read as its type
 *  is kept as the customer wrote it and reported, rather than silently
 *  emptied.
 *
 *  The SQL beside each one is the type a rule sees it as. */
const TYPES: { id: FlexType; label: string }[] = [
  { id: '', label: 'VARCHAR2 — as written (default)' },
  { id: 'NUMBER', label: 'NUMBER — numeric' },
  { id: 'DATE', label: 'DATE — stored as YYYY/MM/DD' },
  { id: 'TIMESTAMP', label: 'TIMESTAMP — stored as YYYY/MM/DD' },
  { id: 'TIME', label: 'TIME — time of day' },
  { id: 'FLAG', label: 'FLAG — Y or N' },
];

const NOT_LOADED = '';

export function FlexfieldDialog({
  workspaceId,
  componentId,
  component,
  admin,
  onClose,
}: {
  workspaceId: number;
  componentId: number;
  component: string;
  admin: boolean;
  onClose: () => void;
}) {
  const found = useFlexfields(workspaceId, componentId);
  const actions = useJourneyActions(workspaceId);
  // What has been chosen here but not yet read back from the server.
  const [chosen, setChosen] = useState<Record<string, Flexfield>>({});

  const columns = found.data?.columns ?? [];
  const slots = found.data?.slots ?? {};
  const held = (column: Flexfield): Flexfield => chosen[column.column] ?? column;
  const all = (): Flexfield[] => columns.map(held);

  /* Saved as each choice is made, and whole: a slot carries one column, so
     what is in which slot can only be sent as a set. The server refuses a
     slot asked for twice, and the line in the footer says so. */
  const auto = useAutosave({
    initial: columns,
    save: (next: Flexfield[]) => actions.setFlexfields.mutateAsync({ componentId, columns: next }),
  });

  const set = (column: Flexfield, part: Partial<Flexfield>) => {
    const next = { ...chosen, [column.column]: { ...held(column), ...part } };
    setChosen(next);
    if (admin) auto.flush(columns.map((c) => next[c.column] ?? held(c)));
  };

  const close = () => {
    if (admin) auto.flush(all());
    onClose();
  };

  /** Which slots a column may be put in: the free ones, and its own. */
  const offered = (column: Flexfield): string[] =>
    Object.keys(slots).filter((slot) => !slots[slot] || slot === held(column).slot);

  return (
    <Modal
      open
      size="large"
      onOpenChange={(open) => !open && close()}
      title={`Flexfields — ${component}`}
      footLeft={admin ? <SaveLine state={auto.state} idle="Saves as you map each one" /> : undefined}
      foot={
        <Button variant="primary" onClick={close}>
          Close
        </Button>
      }
    >
      <p className="pick-intro">
        Columns in <b>{found.data?.sheet || component}</b> that the golden template does not carry. The template is the
        HDL shape, so a column outside it has nowhere to go — unless it is put in one of this component&apos;s fifteen
        flexfield slots, which is what this does.
        {!admin && ' Only an administrator can change this.'}
      </p>

      {!found.data ? (
        <Loading>Loading the sheet…</Loading>
      ) : !found.data.sheet ? (
        <EmptyNote>
          No workbook has been uploaded for this business object yet. Upload one and its extra columns are listed here.
        </EmptyNote>
      ) : !columns.length ? (
        <EmptyNote>
          Every column in <span className="mono">{found.data.sheet}</span> is one the template carries, so there is
          nothing to put in a slot.
        </EmptyNote>
      ) : (
        <>
          <div className="flex-map" role="group" aria-label={`Extra columns of ${component}`}>
            <div className="flex-map-head">
              {/* The three names in the words the rest of the console uses:
                  the customer's column, the flexfield slot it is carried in,
                  and what its values are read as. */}
              <span>Customer Data Column</span>
              <span>Flexfields</span>
              <span>Data Type</span>
            </div>
            {columns.map((column) => {
              const row = held(column);
              return (
                <div className="flex-map-row" key={column.column}>
                  <div className="flex-map-name">
                    <b>{column.column}</b>
                    <span className="dim">
                      {row.slot ? `loaded as ${column.column}` : 'not loaded — the .dat will not carry it'}
                    </span>
                  </div>
                  <select
                    aria-label={`Slot that carries ${column.column}`}
                    value={row.slot}
                    disabled={!admin}
                    onChange={(e) => set(column, { slot: e.target.value })}
                  >
                    <option value={NOT_LOADED}>Do not load it</option>
                    {offered(column).map((slot) => (
                      <option key={slot} value={slot}>
                        {slot}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={`What ${column.column} holds`}
                    value={row.declaredType}
                    disabled={!admin || !row.slot}
                    onChange={(e) => set(column, { declaredType: e.target.value as FlexType })}
                  >
                    {TYPES.map((type) => (
                      <option key={type.id} value={type.id}>
                        {type.label}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
          <p className="field-hint hint-gap">
            {plural(columns.length, 'extra column')} · {plural(Object.values(slots).filter(Boolean).length, 'slot')} of{' '}
            {Object.keys(slots).length} in use. A slot carries one column; the slot itself holds text for every
            workspace, so the type here is how this one reads the values — a date is written YYYY/MM/DD in the .dat, and
            anything that will not read as one is reported by the transform rather than loaded as it stands.
          </p>
          <p className="field-hint">
            <Tag>note</Tag> Mapping a column sends the component back through Transform: what was transformed was built
            without it.
          </p>
        </>
      )}
    </Modal>
  );
}
