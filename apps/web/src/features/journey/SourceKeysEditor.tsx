/* The Source Keys editor: fill attributes from templates such as
 * "{PersonNumber}_{Iterator}". {Attribute} takes that row's value,
 * {Iterator} the row number, {<Component>} the component's name. */

import { Button, EmptyNote, IconButton, Modal, useToast } from '@charlie/ui';
import { useRef, useState } from 'react';

import type { Attribute, SourceKey } from '../../api/journey';
import { plural } from '../../lib/format';

/** Loosely, the way the server compares these names (services/workbook.normalize):
 *  case, spaces, underscores and dashes don't matter. */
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
  saving,
  onSave,
  onClose,
}: {
  component: string;
  attributes: Attribute[];
  initial: SourceKey[];
  saving: boolean;
  onSave: (keys: SourceKey[]) => void;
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
  const [keys, setKeys] = useState<SourceKey[]>(() => {
    const own = initial.find((k) => same(k.key, component));
    if (!own) return [...initial, { key: component, value: component }];
    return initial.map((k) => (k === own ? { ...k, value: plainly(k.value, component) } : k));
  });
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
    setKeys([...keys.filter((k) => k.key !== selected), { key: selected, value: stored }]);
    setValue('');
  };
  const shown = attributes.filter((a) => a.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const changed = JSON.stringify(keys) !== JSON.stringify(initial);

  return (
    <Modal
      open
      size="large"
      onOpenChange={(open) => !open && onClose()}
      title="Source Keys Editor"
      footLeft={<span className="dim">{plural(keys.length, 'attribute')} mapped</span>}
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={saving} onClick={() => (changed ? onSave(keys) : onClose())}>
            {saving ? 'Saving…' : 'Done'}
          </Button>
        </>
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
                    onClick={() => setKeys(keys.filter((k) => k.key !== kv.key))}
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
            <button type="button" className="chip chip-success" onClick={() => insert('Iterator')}>
              Iterator
            </button>
          </div>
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
