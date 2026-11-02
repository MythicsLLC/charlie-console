/* A pod's miscellaneous setup (mockup ui/miscSetup.js): the action codes for
 * each event, and the status mapping — rules "if the action code is one of
 * these, then this status", and a value for everything else. The server
 * cleans and checks it (upper-case, no duplicates, at most 20 rules). */

import { Button, Modal } from '@charlie/ui';
import { useState } from 'react';

import { ACTION_GROUPS, useSaveMiscSetup, type MiscSetup, type Pod } from '../../api/core';
import { SaveLine } from '../../lib/SaveLine';
import { useAutosave } from '../../lib/useAutosave';

const MAX_RULES = 20;
const split = (text: string) =>
  text
    .split(/[,\n]/)
    .map((c) => c.trim())
    .filter(Boolean);

export function MiscSetupDialog({ pod, onClose }: { pod: Pod; onClose: () => void }) {
  const saved = pod.miscSetup;
  const save = useSaveMiscSetup();
  const [codes, setCodes] = useState<Record<string, string>>(
    Object.fromEntries(ACTION_GROUPS.map(({ key }) => [key, (saved?.actionCodes[key] ?? []).join(', ')])),
  );
  const [rules, setRules] = useState(
    (saved?.statusMapping.rules ?? []).map((r) => ({ codes: r.ifActionCodes.join(', '), then: r.then })),
  );
  const [otherwise, setOtherwise] = useState(saved?.statusMapping.else ?? '');

  /** The setup as the server holds it, built from what the boxes say. */
  const built = (
    next: { codes?: Record<string, string>; rules?: typeof rules; otherwise?: string } = {},
  ): MiscSetup => {
    const theCodes = next.codes ?? codes;
    const theRules = next.rules ?? rules;
    return {
      version: 1,
      actionCodes: Object.fromEntries(
        ACTION_GROUPS.map(({ key }) => [key, split(theCodes[key] ?? '')]),
      ) as MiscSetup['actionCodes'],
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
        {ACTION_GROUPS.map(({ key, label }) => (
          <div className="form-field" key={key}>
            <label htmlFor={`misc_${key}`}>{label}</label>
            <input
              id={`misc_${key}`}
              className="mono"
              value={codes[key] ?? ''}
              onChange={(e) => setCodes({ ...codes, [key]: e.target.value })}
              onBlur={() => keep()}
              placeholder={key === 'globalTransfer' ? 'GLB_TRANSFER' : key.toUpperCase()}
            />
          </div>
        ))}
        <h4 className="push-h full">Status mapping</h4>
        {rules.map((rule, i) => (
          <div className="form-field full misc-rule" key={i}>
            <input
              aria-label={`Rule ${i + 1} action codes`}
              className="mono"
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
