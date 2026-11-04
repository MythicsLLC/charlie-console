/* A pod's miscellaneous setup (mockup ui/miscSetup.js): the action codes for
 * each event, and the status mapping — rules "if the action code is one of
 * these, then this status", and a value for everything else. The server
 * cleans and checks it (upper-case, no duplicates, at most 20 rules).
 *
 * The codes are held per assignment type, because what a worker's hire,
 * rehire, termination and global transfer are called depends on the kind of
 * assignment: an employee is hired by HIRE and a contingent worker added by
 * ADD_CWK. The types are the instance's own and are read off the pod's report
 * rather than typed (`useAssignmentTypes`); the boxes offer the action codes
 * that pod holds, so nothing here is remembered. */

import { Button, Modal } from '@charlie/ui';
import { useState } from 'react';

import {
  ACTION_GROUPS,
  useAssignmentTypes,
  useSaveMiscSetup,
  type ActionGroup,
  type MiscSetup,
  type Pod,
} from '../../api/core';
import { SaveLine } from '../../lib/SaveLine';
import { useAutosave } from '../../lib/useAutosave';

const MAX_RULES = 20;
const CODES = 'misc_pod_codes'; // the datalist every code box reads

const split = (text: string) =>
  text
    .split(/[,\n]/)
    .map((c) => c.trim())
    .filter(Boolean);

/** The codes typed for one assignment type, one box per event. */
type Boxes = Record<ActionGroup, string>;

const blank = (): Boxes => Object.fromEntries(ACTION_GROUPS.map(({ key }) => [key, ''])) as Boxes;

export function MiscSetupDialog({ pod, onClose }: { pod: Pod; onClose: () => void }) {
  const saved = pod.miscSetup;
  const save = useSaveMiscSetup();
  // What an administrator named, where the pod's report binds the assignment
  // types to no lookup. Empty while the pod answers for itself.
  const [picked, setPicked] = useState(saved?.assignmentTypeLookup ?? '');
  const found = useAssignmentTypes(pod.id, picked);
  const reported = found.data?.types ?? [];
  const podCodes = found.data?.actionCodes ?? [];

  const [codes, setCodes] = useState<Record<string, Boxes>>(() =>
    Object.fromEntries(
      Object.entries(saved?.actionCodes ?? {}).map(([kind, groups]) => [
        kind,
        Object.fromEntries(ACTION_GROUPS.map(({ key }) => [key, (groups[key] ?? []).join(', ')])) as Boxes,
      ]),
    ),
  );
  const [rules, setRules] = useState(
    (saved?.statusMapping.rules ?? []).map((r) => ({ codes: r.ifActionCodes.join(', '), then: r.then })),
  );
  const [otherwise, setOtherwise] = useState(saved?.statusMapping.else ?? '');

  /* The types the dialog has a row for: what the pod reports, then anything
   * the setup already names that it no longer does. A report loaded again
   * without a type must not take its codes away silently — the row stays, so
   * they can be read and cleared. */
  const names = reported.map((t) => t.value);
  const dropped = Object.keys(codes).filter((kind) => !names.includes(kind));
  const rows = [
    ...reported.map((t) => ({ value: t.value, meaning: t.meaning, reported: true })),
    ...dropped.map((value) => ({ value, meaning: '', reported: false })),
  ];

  /** The setup as the server holds it, built from what the boxes say. */
  const built = (
    next: { codes?: Record<string, Boxes>; rules?: typeof rules; otherwise?: string; lookup?: string } = {},
  ): MiscSetup => {
    const theCodes = next.codes ?? codes;
    const theRules = next.rules ?? rules;
    return {
      version: 2,
      actionCodes: Object.fromEntries(
        rows.map(({ value }) => [
          value,
          Object.fromEntries(ACTION_GROUPS.map(({ key }) => [key, split(theCodes[value]?.[key] ?? '')])) as Record<
            ActionGroup,
            string[]
          >,
        ]),
      ),
      assignmentTypeLookup: next.lookup ?? picked,
      statusMapping: {
        rules: theRules.map((r) => ({ ifActionCodes: split(r.codes), then: r.then })),
        else: next.otherwise ?? otherwise,
      },
    };
  };

  // The setup is a pod's own and nothing else reads it until a load runs, so
  // it writes itself: each box as it is left, and the whole of it on close.
  const auto = useAutosave({
    initial: built(),
    save: (setup: MiscSetup) => save.mutateAsync({ id: pod.id, setup }),
  });
  const keep = (next?: Parameters<typeof built>[0]) => auto.flush(built(next));

  function setCode(kind: string, group: ActionGroup, value: string) {
    setCodes({ ...codes, [kind]: { ...(codes[kind] ?? blank()), [group]: value } });
  }

  function setRule(i: number, field: 'codes' | 'then', value: string) {
    setRules(rules.map((r, j) => (j === i ? { ...r, [field]: value } : r)));
  }

  function close() {
    keep();
    onClose();
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      title={`Miscellaneous setup · ${pod.name}`}
      size="large"
      footLeft={<SaveLine state={auto.state} idle="Saves as you leave each box" />}
      foot={
        <Button variant="primary" onClick={close}>
          Close
        </Button>
      }
    >
      <form className="form-grid" onSubmit={(event) => event.preventDefault()}>
        <h4 className="push-h full">Action codes</h4>
        <p className="field-hint full">
          What this instance calls each event, per assignment type: an employee is hired by one code and a contingent
          worker added by another.{' '}
          {found.data?.lookup ? (
            <>
              The types come from <span className="mono">{found.data.lookup}</span>, as {pod.name} reports it.
            </>
          ) : null}
        </p>
        {/* The codes the pod holds for an action, offered to every box: typed
            from memory is how a rule goes looking for TERMINATION where the
            instance says TERM. */}
        <datalist id={CODES}>
          {podCodes.map((code) => (
            <option key={code.value} value={code.value}>
              {code.meaning}
            </option>
          ))}
        </datalist>
        {found.isPending && <p className="field-hint full">Reading {pod.name}&apos;s assignment types…</p>}
        {!found.isPending && rows.length === 0 && (
          <div className="form-field full">
            <label htmlFor="misc_lookup">
              {pod.name} has not reported its assignment types. Which of its lookups holds them?
            </label>
            <select
              id="misc_lookup"
              value={picked}
              onChange={(e) => {
                setPicked(e.target.value);
                keep({ lookup: e.target.value });
              }}
            >
              <option value="">Choose a lookup…</option>
              {(found.data?.lookups ?? []).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <span className="field-hint">
              Load the pod&apos;s lookup report and the types answer for themselves; until then, naming the lookup here
              is what the setup is written against.
            </span>
          </div>
        )}
        {rows.map(({ value, meaning, reported: isReported }) => (
          <fieldset className="misc-type full" key={value}>
            <legend>
              <span className="mono">{value}</span>
              {meaning && <span className="dim"> · {meaning}</span>}
              {!isReported && <span className="dim"> · no longer reported by {pod.name}</span>}
            </legend>
            {ACTION_GROUPS.map(({ key, label }) => (
              <div className="form-field" key={key}>
                <label htmlFor={`misc_${value}_${key}`}>{label}</label>
                <input
                  id={`misc_${value}_${key}`}
                  className="mono"
                  list={CODES}
                  value={codes[value]?.[key] ?? ''}
                  onChange={(e) => setCode(value, key, e.target.value)}
                  onBlur={() => keep()}
                  placeholder={key === 'globalTransfer' ? 'GLB_TRANSFER' : key.toUpperCase()}
                />
              </div>
            ))}
          </fieldset>
        ))}
        <h4 className="push-h full">Status mapping</h4>
        {rules.map((rule, i) => (
          <div className="form-field full misc-rule" key={i}>
            <input
              aria-label={`Rule ${i + 1} action codes`}
              className="mono"
              list={CODES}
              value={rule.codes}
              onChange={(e) => setRule(i, 'codes', e.target.value)}
              onBlur={() => keep()}
              placeholder="HIRE, REHIRE"
            />
            <span aria-hidden="true">→</span>
            <input
              aria-label={`Rule ${i + 1} result`}
              value={rule.then}
              onChange={(e) => setRule(i, 'then', e.target.value)}
              onBlur={() => keep()}
              placeholder="ACTIVE"
            />
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                const left = rules.filter((_, j) => j !== i);
                setRules(left);
                keep({ rules: left }); // removing a rule is the act itself
              }}
            >
              Remove
            </Button>
          </div>
        ))}
        <div className="form-field full">
          <Button
            size="sm"
            blockedReason={rules.length >= MAX_RULES ? `At most ${MAX_RULES} rules` : undefined}
            onClick={() => setRules([...rules, { codes: '', then: '' }])}
          >
            + Add rule
          </Button>
        </div>
        <div className="form-field full">
          <label htmlFor="misc_else">Otherwise</label>
          <input
            id="misc_else"
            value={otherwise}
            onChange={(e) => setOtherwise(e.target.value)}
            onBlur={() => keep()}
            placeholder="INACTIVE"
          />
          <span className="field-hint">The status for any action code no rule mentions.</span>
        </div>
      </form>
    </Modal>
  );
}
