/* Bringing rules in from a file.
 *
 * Two steps, because an import that only reported itself afterwards would be
 * one nobody could check first. The file is read against this catalog and
 * this library without creating anything, and what comes back is a line per
 * rule saying what importing it would do: a new rule, a rule whose name is
 * already taken here, one the library already holds exactly as the file has
 * it, one written for a component this catalog does not have, or one whose
 * SQL this schema refuses. Everything that can be imported arrives ticked -
 * "bring in this file" is the common case - and the rest is explained
 * beside the rule it is about rather than counted at the bottom.
 *
 * Whatever the file claims, every rule lands as a **draft** authored by
 * whoever imported it. Configured means a test passed here; approved means
 * somebody here read it against the components here. A file carries neither,
 * and a console that let it would be running checks nobody reviewed.
 */

import { Button, Checkbox, cx, Modal } from '@charlie/ui';
import { useRef, useState } from 'react';

import {
  canImport,
  previewRuleImport,
  useImportRules,
  type ImportVerdict,
  type Rule,
  type RuleImportItem,
  type RuleImportPlan,
  type RuleSkipped,
} from '../../api/core';
import { errorText, formatStamp, plural } from '../../lib/format';
import { useRun } from '../../lib/useRun';

/* What each verdict is called where it is read, and whether it is something
 * to do. The words are short because they sit in a list of twenty: the note
 * beside each rule is where the sentence goes. */
const VERDICT: Record<ImportVerdict, { label: string; tone: string }> = {
  new: { label: 'New', tone: 'is-new' },
  renamed: { label: 'Name taken', tone: 'is-renamed' },
  duplicate: { label: 'Already here', tone: 'is-dup' },
  unknown: { label: 'Not in this catalog', tone: 'is-lost' },
  invalid: { label: 'Refused here', tone: 'is-lost' },
};

const LEVEL: Record<string, string> = {
  component: 'One component',
  business_object: 'A business object',
  module: 'A module',
  global: 'Any component',
  common: 'Built in',
};

export function RuleImport({ onClose }: { onClose: (created?: Rule[]) => void }) {
  const run = useRun();
  const importing = useImportRules();
  const picker = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [plan, setPlan] = useState<RuleImportPlan | null>(null);
  const [reading, setReading] = useState(false);
  const [over, setOver] = useState(false);
  /* What the file, or the server, said was wrong with it. Shown in the
   * dialog rather than as a toast: it is about the file in front of
   * somebody, and the next thing they do is choose another one. */
  const [problem, setProblem] = useState('');
  /** Which rules are ticked, by their place in the file: two rules of one
   *  file may share a name, and the index is what cannot. */
  const [ticked, setTicked] = useState<ReadonlySet<number>>(() => new Set());
  /** What the import itself could not create, where that happened. The
   *  preview will usually have said so; this is what happened. */
  const [left, setLeft] = useState<RuleSkipped[] | null>(null);

  async function choose(file: File | undefined) {
    if (!file) return;
    setProblem('');
    setPlan(null);
    setLeft(null);
    setName(file.name);
    setReading(true);
    try {
      const read = await previewRuleImport(file);
      setPlan(read);
      setTicked(new Set(read.rules.filter((item) => canImport(item.verdict)).map((item) => item.index)));
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setReading(false);
    }
  }

  const items = plan?.rules ?? [];
  const takeable = items.filter((item) => canImport(item.verdict));
  const chosen = items.filter((item) => ticked.has(item.index));
  const all = takeable.length > 0 && chosen.length === takeable.length;

  const tick = (index: number) => {
    const next = new Set(ticked);
    if (!next.delete(index)) next.add(index);
    setTicked(next);
  };

  async function bringIn() {
    const out = await run(
      () => importing.mutateAsync(chosen.map((item) => item.rule)),
      (result) =>
        result.created.length
          ? `${plural(result.created.length, 'rule')} imported as ${result.created.length === 1 ? 'a draft' : 'drafts'}`
          : 'Nothing was imported',
    );
    // Anything the import could not do is said here rather than swallowed by
    // a toast that has already gone: the dialog stays, lists what was left,
    // and closing it is then somebody's decision rather than a surprise.
    if (out.skipped.length) {
      setLeft(out.skipped);
      setPlan(null);
      return;
    }
    onClose(out.created);
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title="Import rules"
      size="large"
      foot={
        <>
          <Button onClick={() => onClose()}>{left ? 'Close' : 'Cancel'}</Button>
          {!left && (
            <Button variant="primary" disabled={!chosen.length || importing.isPending} onClick={() => void bringIn()}>
              {importing.isPending ? 'Importing…' : `Import ${chosen.length ? plural(chosen.length, 'rule') : 'rules'}`}
            </Button>
          )}
        </>
      }
    >
      {left ? (
        <div className="rule-import-left">
          <p>
            {plural(left.length, 'rule')} {left.length === 1 ? 'was' : 'were'} not imported. The rest were, as drafts.
          </p>
          <ul>
            {left.map((one) => (
              <li key={`${one.name}-${one.reason}`}>
                <b>{one.name}</b> — {one.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <>
          {/* A dashed edge says something can be dropped on it, so something
              can: the browser hands over the same File either way. */}
          <div
            className={cx('rule-import-drop', over && 'is-over', name && 'has-file')}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              void choose(e.dataTransfer.files?.[0]);
            }}
          >
            <div className="rule-import-drop-text">
              <b className={name ? 'mono' : undefined}>{name || 'Drop a rule file here'}</b>
              <span>
                {plan
                  ? `${plural(items.length, 'rule')} in it${plan.exportedBy ? `, exported by ${plan.exportedBy}` : ''}${
                      plan.exportedAt ? ` on ${formatStamp(plan.exportedAt)}` : ''
                    }`
                  : 'or choose one. A .json file exported from a Charlie console.'}
              </span>
            </div>
            <input
              ref={picker}
              type="file"
              accept=".json,application/json"
              className="visually-hidden"
              aria-label="Choose a rule file"
              onChange={(e) => {
                const file = e.target.files?.[0];
                // Cleared, so choosing the same file twice reads it twice:
                // a file edited between two tries is a different file.
                e.target.value = '';
                void choose(file);
              }}
            />
            <Button size="sm" data-autofocus onClick={() => picker.current?.click()}>
              {name ? 'Choose another' : 'Choose file'}
            </Button>
          </div>

          {reading && <p className="field-hint">Reading it…</p>}
          {problem && (
            <p className="rule-import-problem" role="alert">
              {problem}
            </p>
          )}

          {plan && (
            <>
              <div className="rule-import-head">
                {/* Only where there is something to tick. A file nothing can
                    be taken from says so in words; a disabled box beside the
                    words is a control offering nothing. */}
                {takeable.length > 0 && (
                  <Checkbox
                    aria-label={all ? 'Clear all' : 'Import every rule that can be'}
                    checked={all}
                    indeterminate={!all && chosen.length > 0}
                    onChange={(e) => setTicked(new Set(e.target.checked ? takeable.map((item) => item.index) : []))}
                  />
                )}
                <span>
                  {takeable.length
                    ? `${chosen.length} of ${plural(takeable.length, 'rule')} that can be imported`
                    : 'None of these can be imported here'}
                </span>
              </div>
              <ul className="rule-import-list">
                {items.map((item) => (
                  <ImportRow
                    key={item.index}
                    item={item}
                    ticked={ticked.has(item.index)}
                    onTick={() => tick(item.index)}
                  />
                ))}
              </ul>
              {/* Said once, under the list, because it is true of every rule
                  in it and a badge per row saying "draft" would be noise. */}
              <p className="field-hint">
                Imported rules arrive as drafts of yours, whatever they were where they came from: a test here is what
                makes one configured, and an administrator here is what approves it.
              </p>
            </>
          )}
        </>
      )}
    </Modal>
  );
}

function ImportRow({ item, ticked, onTick }: { item: RuleImportItem; ticked: boolean; onTick: () => void }) {
  const can = canImport(item.verdict);
  const verdict = VERDICT[item.verdict];
  return (
    <li className={cx('rule-import-row', !can && 'is-out')}>
      {can ? (
        <Checkbox aria-label={`Import ${item.name}`} checked={ticked} onChange={onTick} />
      ) : (
        <span className="rule-import-gap" aria-hidden="true" />
      )}
      <div className="rule-import-main">
        <div className="rule-import-name">
          {item.name}
          {item.name !== item.rule.name && <span className="dim"> — was {item.rule.name}</span>}
        </div>
        <div className="rule-import-meta">
          <span className={cx('rule-badge', verdict.tone)}>{verdict.label}</span>
          <span className="rule-import-where">
            {LEVEL[item.rule.scope] ?? item.rule.scope}
            {item.reach && ` · ${item.reach}`}
          </span>
          {item.rule.severity === 'warning' && <span className="rule-badge is-warning">Warning</span>}
        </div>
        {item.note && <div className="rule-import-note">{item.note}</div>}
      </div>
    </li>
  );
}
