/* A pod's miscellaneous setup (mockup ui/miscSetup.js): the action codes for
 * each event, and the status mapping — rules "if the action code is one of
 * these, then this status", and a value for everything else. The server
 * cleans and checks it (upper-case, no duplicates, at most 20 rules). */

import { Button, Modal } from '@charlie/ui';
import { useState, type FormEvent } from 'react';

import { ACTION_GROUPS, useSaveMiscSetup, type MiscSetup, type Pod } from '../../api/core';
import { quietly, useRun } from '../../lib/useRun';

const MAX_RULES = 20;
const split = (text: string) =>
  text
    .split(/[,\n]/)
    .map((c) => c.trim())
    .filter(Boolean);

export function MiscSetupDialog({ pod, onClose }: { pod: Pod; onClose: () => void }) {
  const saved = pod.miscSetup;
  const save = useSaveMiscSetup();
  const run = useRun();
  const [codes, setCodes] = useState<Record<string, string>>(
    Object.fromEntries(ACTION_GROUPS.map(({ key }) => [key, (saved?.actionCodes[key] ?? []).join(', ')])),
  );
  const [rules, setRules] = useState(
    (saved?.statusMapping.rules ?? []).map((r) => ({ codes: r.ifActionCodes.join(', '), then: r.then })),
  );
  const [otherwise, setOtherwise] = useState(saved?.statusMapping.else ?? '');

  function setRule(i: number, field: 'codes' | 'then', value: string) {
    setRules(rules.map((r, j) => (j === i ? { ...r, [field]: value } : r)));
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const setup: MiscSetup = {
      version: 1,
      actionCodes: Object.fromEntries(
        ACTION_GROUPS.map(({ key }) => [key, split(codes[key] ?? '')]),
      ) as MiscSetup['actionCodes'],
      statusMapping: { rules: rules.map((r) => ({ ifActionCodes: split(r.codes), then: r.then })), else: otherwise },
    };
    quietly(run(() => save.mutateAsync({ id: pod.id, setup }), `Saved the setup for ${pod.name}`).then(onClose));
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Miscellaneous setup · ${pod.name}`}
      size="large"
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => submit()} disabled={save.isPending}>
            Save setup
          </Button>
        </>
      }
    >
      <form className="form-grid" onSubmit={submit}>
        <h4 className="push-h full">Action codes</h4>
        {ACTION_GROUPS.map(({ key, label }) => (
          <div className="form-field" key={key}>
            <label htmlFor={`misc_${key}`}>{label}</label>
            <input
              id={`misc_${key}`}
              className="mono"
              value={codes[key] ?? ''}
              onChange={(e) => setCodes({ ...codes, [key]: e.target.value })}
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
              placeholder="HIRE, REHIRE"
            />
            <span aria-hidden="true">→</span>
            <input
              aria-label={`Rule ${i + 1} result`}
              value={rule.then}
              onChange={(e) => setRule(i, 'then', e.target.value)}
              placeholder="ACTIVE"
            />
            <Button size="sm" variant="ghost" onClick={() => setRules(rules.filter((_, j) => j !== i))}>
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
            placeholder="INACTIVE"
          />
          <span className="field-hint">The status for any action code no rule mentions.</span>
        </div>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
