/* The Source Keys editor: fill attributes from templates such as
 * "{PersonNumber}_{Iterator:Relationship}". {Attribute} takes that row's
 * value, {Iterator:<Label>} where the component's named count stands,
 * {<Component>} the component's name. Only the named counts are offered as
 * chips - bare {Iterator}, the row's position in the sheet, is still read
 * where a key already holds it. */

import { Button, EmptyNote, IconButton, Modal, useToast } from '@charlie/ui';
import { useMemo, useRef, useState } from 'react';

import { type Attribute, type IteratorRow, iteratorToken, type SourceKey } from '../../api/journey';
import { plural } from '../../lib/format';
import { SaveLine } from '../../lib/SaveLine';
import { useAutosave } from '../../lib/useAutosave';

/** Loosely, the way the server compares these names (services/workbook.normalize):
 *  the attribute's name, spelled exactly as the catalog spells it. */
const same = (a: string, b: string) =>
  a.replace(/[\s_-]+/g, '').toLowerCase() === b.replace(/[\s_-]+/g, '').toLowerCase();

/** The component's own line, said plainly. "{Worker}" on Worker's own line is
 *  the component's name the long way round - the server resolves that token to
 *  exactly the name it is (services/transform.fill_template) - and it reads as
 *  if it stood for something else. The .dat is the same either way. */
const plainly = (value: string, component: string) => (same(value.trim(), `{${component}}`) ? component : value);

export function SourceKeysEditor({
  component,
  attributes,
  initial,
  iterators = [],
  onSave,
  onClose,
}: {
  component: string;
  attributes: Attribute[];
  initial: SourceKey[];
  /** The component's iterators, offered as chips: a count is answered in the
   *  Iterators table and named here, and nobody should have to remember the
   *  shape of the token to use one. */
  iterators?: IteratorRow[];
  onSave: (keys: SourceKey[]) => Promise<unknown>;
  onClose: () => void;
}) {
  const toast = useToast();
  /* The component's own line, there from the start and filled with the
     component's name.

     The entity in METADATA|<entity>|… is the component's name unless a source
     key under that name says otherwise (services/transform.dat_shape), and
     that default was silent: the editor opened with nothing on the component,
     so the one field of the .dat that is not an attribute looked unmapped and
     had to be typed in by hand before it could be read. Seeded here rather
     than on the server, because a component with nothing mapped must not be
     read as a component whose source keys are done (features/journey/status).
     Nothing about the .dat changes either way: this is the fallback, written
     down. */
  const opened = useMemo<SourceKey[]>(() => {
    const own = initial.find((k) => same(k.key, component));
    if (!own) return [...initial, { key: component, value: component }];
    return initial.map((k) => (k === own ? { ...k, value: plainly(k.value, component) } : k));
  }, [initial, component]);
  const [keys, setKeys] = useState<SourceKey[]>(opened);

  /* Filling a value and removing one are each the whole act - there is no
     half-filled state to leave - so each of them writes.

     Seeded with the keys as the editor opened, which includes the
     component's own line: that line is the fallback written down, and
     writing it on open would mark the step done for a component with
     nothing mapped (`features/journey/status`). */
  const auto = useAutosave({ initial: opened, save: onSave });
  const write = (next: SourceKey[]) => {
    setKeys(next);
    auto.flush(next);
  };
  const [selected, setSelected] = useState('METADATA');
  const [value, setValue] = useState('');
  const [filter, setFilter] = useState('');
  const input = useRef<HTMLInputElement>(null);

  const insert = (token: string) => {
    setValue((v) => `${v}{${token}}`);
    input.current?.focus();
  };
  /* Picking an attribute brings up what it is already filled with, so an
     existing source key can be read and edited rather than remembered and
     retyped. Picking one with nothing on it clears the box, which is what
     the placeholder then describes. */
  const pick = (key: string) => {
    setSelected(key);
    setValue(keys.find((k) => k.key === key)?.value ?? '');
  };
  const add = () => {
    const v = value.trim();
    if (!v) return toast('Enter a value first');
    const stored = same(selected, component) ? plainly(v, component) : v;
    write([...keys.filter((k) => k.key !== selected), { key: selected, value: stored }]);
    setValue('');
  };
  const shown = attributes.filter((a) => a.name.toLowerCase().includes(filter.trim().toLowerCase()));

  /** A value typed and not yet filled in is still meant: it goes in on the
   *  way out rather than being dropped for want of one more click. */
  function close() {
    if (value.trim()) add();
    else auto.flush(keys);
    onClose();
  }

  return (
    <Modal
      open
      size="large"
      onOpenChange={(open) => !open && close()}
      title="Source Keys Editor"
      footLeft={
        <span className="foot-said">
          <span className="dim">{plural(keys.length, 'attribute')} mapped</span>
          <SaveLine state={auto.state} idle="Saves as you fill each one in" />
        </span>
      }
      foot={
        <Button variant="primary" onClick={close}>
          Done
        </Button>
      }
    >
      <p className="pick-intro dim">{component}</p>
      <div className="src-keys-grid">
        <div>
          <div className="src-keys-head">Filled attribute values</div>
          {keys.length ? (
            <div className="row-list picker-list">
              {keys.map((kv) => (
                <div className="row-item" key={kv.key}>
                  {/* The filled value is the thing someone looks at to decide
                      it is wrong, so it is also the thing they click. */}
                  <button
                    type="button"
                    className="src-key-edit mono"
                    aria-label={`Edit ${kv.key}`}
                    onClick={() => pick(kv.key)}
                  >
                    <b>{`{${kv.key}}`}</b>
                    <div className="dim">{kv.value}</div>
                  </button>
                  <IconButton
                    className="icon-btn-sm"
                    label={`Remove ${kv.key}`}
                    onClick={() => write(keys.filter((k) => k.key !== kv.key))}
                  >
                    ✕
                  </IconButton>
                </div>
              ))}
            </div>
          ) : (
            <EmptyNote>No values filled yet.</EmptyNote>
          )}
        </div>
        <div>
          <label className="src-keys-head" htmlFor="srcKeyAttr">
            Select source key attribute
          </label>
          <select id="srcKeyAttr" className="src-key-select" value={selected} onChange={(e) => pick(e.target.value)}>
            {/* The METADATA line in order: the action, the entity, then its
             * attributes. METADATA sets the action each data line starts with,
             * the component's own name the entity the line names. */}
            <option value="METADATA">METADATA</option>
            <option value={component}>{component}</option>
            {attributes.map((a) => (
              <option key={a.id} value={a.name}>
                {a.name}
              </option>
            ))}
          </select>
          <div className="src-key-row">
            <input
              ref={input}
              id="srcKeyValue"
              aria-label={`Value for ${selected}`}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), add())}
              placeholder={`Enter value for {${selected}}…`}
            />
            <Button size="sm" variant="primary" onClick={add}>
              Save
            </Button>
          </div>
          <div className="field-hint">Click chips below to insert into the input field:</div>
          <div className="src-key-chips">
            {/* Not on the component's own line: a line that is only its own
                token says its name the long way round. Everywhere else it is
                the usual way to put the component's name into a value. */}
            {!same(selected, component) && (
              <button
                type="button"
                className="chip chip-accent"
                onClick={() => insert(component)}
              >{`{${component}}`}</button>
            )}
            <button type="button" className="chip chip-warning" onClick={() => insert('MERGE')}>
              MERGE
            </button>
            {/* One chip per iterator the component's table names, and no
                chip for bare {Iterator}: the row's position in the sheet is
                not a count of anything a person has more than one of, and
                offering it here was offering the wrong answer first. A key
                that already holds it still works and still reads back; the
                Iterators table is where a count is defined now. */}
            {iterators.map((it) => (
              <button
                type="button"
                key={it.label}
                className="chip chip-success"
                onClick={() => insert(`Iterator:${it.label}`)}
              >
                {iteratorToken(it.label)}
              </button>
            ))}
          </div>
          {iterators.length === 0 && (
            <div className="field-hint">
              No iterators yet — name one in the Iterators table and it appears here as a chip.
            </div>
          )}
          <div className="field-hint hint-gap">Attributes ({attributes.length})</div>
          <input
            className="src-key-filter"
            aria-label="Filter attributes"
            placeholder="Filter attributes…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <div className="src-key-chips">
            {shown.map((a) => (
              <button type="button" key={a.id} className="chip src-attr-chip" onClick={() => insert(a.name)}>
                {`{${a.name}}`}
              </button>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}
