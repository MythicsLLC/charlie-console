/* Mapping a component's descriptive flexfields to the customer's columns.
 *
 * Every other attribute is filled from the column that shares its name,
 * because both sides are Oracle's own: the golden template says
 * `EffectiveStartDate` and so does the workbook. A flexfield has no such
 * luck. The instance calls the segment `PER_INFO_DFF_Cost_Centre` because
 * that is what the customer's administrator called it years ago, and the
 * workbook says "Cost Centre" - so until somebody says those are the same
 * thing, the flexfield loads empty, quietly, because an empty flexfield is
 * an ordinary thing for a load to carry.
 *
 * So this says it: a row per flexfield, the column it is filled from, and
 * what its values mean. The slot itself is text for every workspace - a slot
 * cannot be a date here and a number next door - so the type here is this
 * workspace's reading of the values, which is what the transform formats by.
 */

import { Button, EmptyNote, Loading, Modal, Tag } from '@charlie/ui';
import { useState } from 'react';

import { useAttributes, useJourneyActions, type Attribute, type FlexfieldIn, type Sheet } from '../../api/journey';
import { plural } from '../../lib/format';
import { SaveLine } from '../../lib/SaveLine';
import { useAutosave } from '../../lib/useAutosave';

/** What a flexfield's values can be read as. The slot holds text whatever is
 *  chosen; this is what the transform formats by, and what a validation run
 *  then checks is readable. */
const TYPES: { id: FlexfieldIn['declaredType']; label: string }[] = [
  { id: '', label: 'Text (as written)' },
  { id: 'DATE', label: 'Date → YYYY-MM-DD' },
  { id: 'NUMBER', label: 'Number' },
];

const sameish = (a: string, b: string) =>
  a.replace(/[\s_-]+/g, '').toLowerCase() === b.replace(/[\s_-]+/g, '').toLowerCase();

export function FlexfieldDialog({
  workspaceId,
  componentId,
  component,
  sheet,
  admin,
  onClose,
}: {
  workspaceId: number;
  componentId: number;
  component: string;
  /** The uploaded sheet for this component, where there is one: its columns
   *  are what there is to map to. */
  sheet: Sheet | null;
  admin: boolean;
  onClose: () => void;
}) {
  const attrs = useAttributes(workspaceId, componentId);
  const actions = useJourneyActions(workspaceId);
  const [mapping, setMapping] = useState<Record<number, FlexfieldIn>>({});

  const flexfields = (attrs.data ?? []).filter((a) => a.flexfield && !a.removed);
  const held = (attr: Attribute): FlexfieldIn =>
    mapping[attr.id] ?? {
      attributeId: attr.id,
      sourceColumn: attr.sourceColumn,
      declaredType: attr.declaredType,
    };
  const all = (): FlexfieldIn[] => flexfields.map(held);

  /* Saved as each row is left, like every other editor here. Saved whole,
     because two flexfields filled from one column is the mistake worth
     catching and it is only visible in the set - the server refuses it and
     the line below says so. */
  const auto = useAutosave({
    initial: flexfields.map((a) => ({
      attributeId: a.id,
      sourceColumn: a.sourceColumn,
      declaredType: a.declaredType,
    })),
    save: (flex: FlexfieldIn[]) => actions.setFlexfields.mutateAsync({ componentId, flexfields: flex }),
  });

  const set = (attr: Attribute, part: Partial<FlexfieldIn>) => {
    const next = { ...held(attr), ...part };
    const held_ = { ...mapping, [attr.id]: next };
    setMapping(held_);
    if (admin) auto.flush(flexfields.map((a) => held_[a.id] ?? held(a)));
  };

  const close = () => {
    if (admin) auto.flush(all());
    onClose();
  };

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
        A flexfield is this instance&apos;s own segment, so its name is the instance&apos;s and the column in the
        workbook is the customer&apos;s. Say which fills which, and what the values in it mean.
        {!admin && ' Only an administrator can change this.'}
      </p>

      {!attrs.data ? (
        <Loading>Loading flexfields…</Loading>
      ) : !flexfields.length ? (
        <EmptyNote>
          {component} loads no flexfields. They arrive with the golden template an instance generates, or from the
          mandatory-fields report its pod answers with.
        </EmptyNote>
      ) : (
        <>
          <div className="flex-map" role="group" aria-label={`Flexfields of ${component}`}>
            <div className="flex-map-head">
              <span>In the tool</span>
              <span>Filled from the workbook</span>
              <span>Read its values as</span>
            </div>
            {flexfields.map((attr) => {
              const row = held(attr);
              // A column of the sheet whose name is near enough the
              // flexfield's own: what it would have been filled from anyway.
              const itsOwn = (sheet?.columns ?? []).find((c) => sameish(c, attr.name));
              return (
                <div className="flex-map-row" key={attr.id}>
                  <div className="flex-map-name">
                    <b>{attr.name}</b>
                    <span className="dim mono">{attr.column || 'slot assigned at the first transform'}</span>
                  </div>
                  {sheet ? (
                    <select
                      aria-label={`Column that fills ${attr.name}`}
                      value={row.sourceColumn}
                      disabled={!admin}
                      onChange={(e) => set(attr, { sourceColumn: e.target.value })}
                    >
                      <option value="">{itsOwn ? `Its own name — ${itsOwn}` : 'Its own name — no such column'}</option>
                      {sheet.columns.map((column) => (
                        <option key={column} value={column}>
                          {column}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      aria-label={`Column that fills ${attr.name}`}
                      value={row.sourceColumn}
                      disabled={!admin}
                      placeholder="Upload the workbook to choose a column"
                      onChange={(e) => set(attr, { sourceColumn: e.target.value })}
                      onBlur={() => admin && auto.flush(all())}
                    />
                  )}
                  <select
                    aria-label={`What ${attr.name} holds`}
                    value={row.declaredType}
                    disabled={!admin}
                    onChange={(e) => set(attr, { declaredType: e.target.value as FlexfieldIn['declaredType'] })}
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
            {plural(flexfields.length, 'flexfield')} · the slot itself holds text for every workspace, so the type here
            is how this one reads the values: a date is written as YYYY-MM-DD in the .dat, and anything that will not
            read as one is reported by the transform rather than loaded as it stands.
          </p>
          {sheet && (
            <p className="field-hint">
              Columns offered are the ones in <span className="mono">{sheet.name}</span>, as uploaded. Mapping one sends
              the component back through Transform: what was transformed was built from the old mapping.
            </p>
          )}
          <p className="field-hint">
            <Tag>note</Tag> One column fills one flexfield. Mapping two of them to the same column is refused.
          </p>
        </>
      )}
    </Modal>
  );
}
