/* A pod's miscellaneous setup (mockup ui/miscSetup.js): the action codes for
 * each event, and the status mapping — rules "if the action code is one of
 * these, then this status", and a value for everything else. The server
 * cleans and checks it (upper-case, no duplicates, at most 20 rules).
 *
 * The codes are held per assignment type, because what a worker's hire,
 * rehire, termination and global transfer are called depends on the kind of
 * assignment: an employee is hired by HIRE and a contingent worker added by
 * ADD_CWK. A row is a type and its four events, and rows are added as the
 * instance needs them — typed in, because only this customer knows which
 * kinds of assignment it loads.
 *
 * What the pod reports fills in behind both: the assignment types it has
 * (`useAssignmentTypes`) and the action codes it holds are offered as you
 * type, so a code is picked rather than remembered. Neither constrains what
 * can be typed.
 */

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
const MAX_TYPES = 40; // as the server holds it
const CODES = 'misc_pod_codes'; // the action codes this pod holds
const TYPES = 'misc_pod_types'; // the assignment types it reports

const split = (text: string) =>
  text
    .split(/[,\n]/)
    .map((c) => c.trim())
    .filter(Boolean);

/** One row: an assignment type, and what each of its events is called. */
interface Row {
  kind: string;
  codes: Record<ActionGroup, string>;
}

const blank = (): Row => ({
  kind: '',
  codes: Object.fromEntries(ACTION_GROUPS.map(({ key }) => [key, ''])) as Record<ActionGroup, string>,
});

export function MiscSetupDialog({ pod, onClose }: { pod: Pod; onClose: () => void }) {
  const saved = pod.miscSetup;
  const save = useSaveMiscSetup();
  const found = useAssignmentTypes(pod.id);
  const podTypes = found.data?.types ?? [];
  const podCodes = found.data?.actionCodes ?? [];

  const [rows, setRows] = useState<Row[]>(() => {
    const held = Object.entries(saved?.actionCodes ?? {}).map(([kind, groups]) => ({
      kind,
      codes: Object.fromEntries(ACTION_GROUPS.map(({ key }) => [key, (groups[key] ?? []).join(', ')])) as Record<
        ActionGroup,
        string
      >,
    }));
    return held.length ? held : [blank()];
  });
  const [rules, setRules] = useState(
    (saved?.statusMapping.rules ?? []).map((r) => ({ codes: r.ifActionCodes.join(', '), then: r.then })),
  );
  const [otherwise, setOtherwise] = useState(saved?.statusMapping.else ?? '');

  /** The setup as the server holds it, built from what the boxes say. */
  const built = (next: { rows?: Row[]; rules?: typeof rules; otherwise?: string } = {}): MiscSetup => {
    const theRows = next.rows ?? rows;
    const theRules = next.rules ?? rules;
    return {
      version: 2,
      // A row nobody has named yet is an untouched row, not a type: it is
      // left out rather than refused, the way a blank mapping rule is.
      actionCodes: Object.fromEntries(
        theRows
          .filter((row) => row.kind.trim())
          .map((row) => [
            row.kind.trim(),
            Object.fromEntries(ACTION_GROUPS.map(({ key }) => [key, split(row.codes[key] ?? '')])) as Record<
              ActionGroup,
              string[]
            >,
          ]),
      ),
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

  /** Types named by more than one row. The server holds the codes by type,
   *  so the last row of a repeated one is all that survives. */
  const named = rows.map((row) => row.kind.trim().toUpperCase()).filter(Boolean);
  const twice = [...new Set(named.filter((kind, i) => named.indexOf(kind) !== i))];

  function setRow(i: number, change: Partial<Row>) {
    setRows(rows.map((row, j) => (j === i ? { ...row, ...change } : row)));
  }

  function setCode(i: number, group: ActionGroup, value: string) {
    setRow(i, { codes: { ...rows[i]!.codes, [group]: value } });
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
          A row per kind of assignment this instance loads: an employee is hired by one code and a contingent worker
          added by another. {pod.name} suggests what it has as you type — its own types and its own codes — and you can
          put in anything else it uses.
        </p>
        {/* What the pod holds, offered to the boxes. Suggestions only: an
            instance that has reported nothing yet still gets typed in. */}
        <datalist id={TYPES}>
          {podTypes.map((type) => (
            <option key={type.value} value={type.value}>
              {type.meaning}
            </option>
          ))}
        </datalist>
        <datalist id={CODES}>
          {podCodes.map((code) => (
            <option key={code.value} value={code.value}>
              {code.meaning}
            </option>
          ))}
        </datalist>
        <div className="misc-types full">
          <div className="misc-type-head" aria-hidden="true">
            <span>Assignment type</span>
            {ACTION_GROUPS.map(({ key, label }) => (
              <span key={key}>{label}</span>
            ))}
            <span />
          </div>
          {rows.map((row, i) => (
            <div className="misc-type-row" key={i}>
              <input
                aria-label={`Assignment type ${i + 1}`}
                className="mono"
                list={TYPES}
                value={row.kind}
                onChange={(e) => setRow(i, { kind: e.target.value })}
                onBlur={() => keep()}
                placeholder="E"
              />
              {ACTION_GROUPS.map(({ key, label }) => (
                <input
                  key={key}
                  // The row first, then the column: `Hire for assignment
                  // type 1` sits inside `Rehire for assignment type 1`, and a
                  // name that is a substring of its neighbour's is a name
                  // nothing can pick out.
                  aria-label={`Assignment type ${i + 1} — ${label}`}
                  className="mono"
                  list={CODES}
                  value={row.codes[key] ?? ''}
                  onChange={(e) => setCode(i, key, e.target.value)}
                  onBlur={() => keep()}
                  placeholder={key === 'globalTransfer' ? 'GLB_TRANSFER' : key.toUpperCase()}
                />
              ))}
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Remove assignment type ${i + 1}`}
                onClick={() => {
                  const left = rows.filter((_, j) => j !== i);
                  const next = left.length ? left : [blank()];
                  setRows(next);
                  keep({ rows: next }); // removing a row is the act itself
                }}
              >
                Remove
              </Button>
            </div>
          ))}
        </div>
        <div className="form-field full">
          <Button
            size="sm"
            blockedReason={rows.length >= MAX_TYPES ? `At most ${MAX_TYPES} assignment types` : undefined}
            onClick={() => setRows([...rows, blank()])}
          >
            + Add assignment type
          </Button>
          {/* Two rows for one type are one row to the server, which holds the
              codes by type: the second quietly replaces the first. */}
          {twice.length > 0 && (
            <span className="field-hint is-warn">
              {twice.join(', ')} {twice.length === 1 ? 'is' : 'are'} on more than one row. Only the last row of each is
              kept — put a type&apos;s codes together, or give the row its own type.
            </span>
          )}
        </div>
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
