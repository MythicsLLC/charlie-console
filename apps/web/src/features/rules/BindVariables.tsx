/* A rule's bind variables: the values it compares against, and the two
 * places they are read.
 *
 * `BindVariablesDialog` is where they are declared - a dialog of its own
 * over the rule being written, the way Show tables is. They are not a field
 * of the rule form: a variable is a small table of its own, the query beside
 * it is what somebody is looking at while they name one, and four more rows
 * unrolling in the middle of the form push everything else about the rule
 * off the screen. A variable has a name the SQL writes in braces, a
 * description saying what it is for, and the value it is created with - the
 * three the consultant filling this in actually needs, and nothing that only
 * the parser cares about.
 *
 * `BindValues` is where one of those values is changed without touching the
 * rule: for a single test of it, or for one workspace's own validations. It
 * shows what each variable is for and what the library configured it as, so
 * the value being typed over is in front of whoever types it, and it says
 * which values are no longer the library's.
 */

import { Button, Modal } from '@charlie/ui';
import { useEffect } from 'react';

import type { BindKind, BindValues as Values, RuleBind } from '../../api/core';
import { BIND_KINDS, braced, KIND_LABEL, PLACEHOLDER, undeclared, unused } from './bindText';

const MAX_BINDS = 20; // as the server holds it

const blank = (): RuleBind => ({ name: '', description: '', kind: 'text', value: '' });

/** The dialog the SQL box's toolbar and its `{` menu both open.
 *
 *  `startBlank` is how the `{` menu arrives: somebody reached for a name
 *  that does not exist yet, so the dialog opens with an empty row waiting
 *  rather than with a button to make one.
 */
export function BindVariablesDialog({
  binds,
  sql,
  startBlank = false,
  onChange,
  onCommit,
  onInsert,
  onClose,
}: {
  binds: RuleBind[];
  sql: string;
  startBlank?: boolean;
  onChange: (binds: RuleBind[]) => void;
  onCommit: (binds: RuleBind[]) => void;
  onInsert: (text: string) => void;
  onClose: () => void;
}) {
  // Opened from the `{` menu with nothing to edit: the row goes in once, as
  // the dialog opens, and not again on every keystroke after it.
  useEffect(() => {
    if (startBlank && binds.length === 0) onChange([blank()]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startBlank]);

  return (
    <Modal
      open
      size="large"
      onOpenChange={(open) => !open && onClose()}
      title="Bind variables"
      foot={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <p className="pick-intro">
        A rule that looks for &lsquo;HIRE&rsquo; has one customer&apos;s word written into it. Give the word a name
        here, write the name in the SQL, and the same rule runs anywhere &mdash; each workspace says what its own
        customer calls it, and the logic is never copied.
      </p>
      <BindVariables binds={binds} sql={sql} onChange={onChange} onCommit={onCommit} onInsert={onInsert} />
      <p className="field-hint">
        A value goes into the query as a value, never as SQL, so changing one is never changing the rule: it stays
        approved, and it does not go back to draft.
      </p>
    </Modal>
  );
}

export function BindVariables({
  binds,
  sql,
  onChange,
  onCommit,
  onInsert,
}: {
  binds: RuleBind[];
  /** What the box holds, to say which variables it names and which it does
   *  not. */
  sql: string;
  /** A keystroke: the set as it now reads, not yet worth a request. */
  onChange: (binds: RuleBind[]) => void;
  /** Worth writing down: a box left, a row removed, a kind chosen. The set
   *  is passed rather than read back, because a removal has to be saved as
   *  the removal and not as the state before it. */
  onCommit: (binds: RuleBind[]) => void;
  /** Put `{Name}` in the SQL where the caret is. The box owns the caret, so
   *  it is the box that puts it in; here is only the chip that asks. */
  onInsert: (text: string) => void;
}) {
  const set = (i: number, change: Partial<RuleBind>) =>
    onChange(binds.map((b, j) => (j === i ? { ...b, ...change } : b)));

  const named = binds.filter((b) => b.name.trim());
  const idle = unused(sql, named);
  const missing = undeclared(sql, named);
  const twice = [
    ...new Set(named.map((b) => b.name.trim().toLowerCase()).filter((name, i, all) => all.indexOf(name) !== i)),
  ];

  return (
    <div className="binds-pane">
      <div className="binds">
        {binds.length > 0 && (
          <div className="bind-head" aria-hidden="true">
            <span>Name</span>
            <span>What it is for</span>
            <span>Reads as</span>
            <span>Value</span>
            <span />
          </div>
        )}
        {binds.map((bind, i) => (
          <div className="bind-row" key={i}>
            <input
              aria-label={`Bind variable ${i + 1} name`}
              className="mono"
              value={bind.name}
              onChange={(e) => set(i, { name: e.target.value })}
              onBlur={() => onCommit(binds)}
              placeholder="HireCodes"
            />
            <input
              aria-label={`Bind variable ${i + 1} description`}
              value={bind.description}
              onChange={(e) => set(i, { description: e.target.value })}
              onBlur={() => onCommit(binds)}
              placeholder="The action codes this customer hires with"
            />
            <select
              aria-label={`Bind variable ${i + 1} reads as`}
              value={bind.kind}
              onChange={(e) =>
                // A kind is chosen, not typed: there is no leaving it.
                onCommit(binds.map((b, j) => (j === i ? { ...b, kind: e.target.value as BindKind } : b)))
              }
            >
              {BIND_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {KIND_LABEL[kind]}
                </option>
              ))}
            </select>
            <input
              aria-label={`Bind variable ${i + 1} value`}
              className="mono"
              value={bind.value}
              onChange={(e) => set(i, { value: e.target.value })}
              onBlur={() => onCommit(binds)}
              placeholder={PLACEHOLDER[bind.kind]}
            />
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Remove bind variable ${i + 1}`}
              // Removing one is the act itself.
              onClick={() => onCommit(binds.filter((_, j) => j !== i))}
            >
              Remove
            </Button>
          </div>
        ))}
      </div>
      <div className="bind-actions">
        <Button
          size="sm"
          blockedReason={binds.length >= MAX_BINDS ? `At most ${MAX_BINDS} bind variables` : undefined}
          onClick={() => onChange([...binds, blank()])}
        >
          + Add bind variable
        </Button>
        {named.length > 0 && (
          // Chips, like the wildcard above the box: they put the name into
          // the query rather than leaving it to be retyped correctly.
          // Not "…to put in the SQL": the box itself is named SQL, and a
          // name that contains another's is a name nothing can pick out.
          <div className="token-row" role="group" aria-label="Bind variables to insert">
            <span className="field-hint">Insert</span>
            {named.map((bind) => (
              <button
                key={bind.name}
                type="button"
                className="tag tag-btn mono"
                title={bind.description || `Put ${braced(bind.name)} in the SQL`}
                onClick={() => onInsert(braced(bind.name))}
              >
                {braced(bind.name)}
              </button>
            ))}
          </div>
        )}
      </div>
      {twice.length > 0 && (
        <span className="field-hint is-warn">
          {twice.join(', ')} {twice.length === 1 ? 'is' : 'are'} declared twice. A name stands for one value, so give
          each variable its own.
        </span>
      )}
      {missing.length > 0 && (
        <span className="field-hint is-warn">
          The SQL names {missing.map(braced).join(', ')}, which {missing.length === 1 ? 'is' : 'are'} not declared here.
          Add {missing.length === 1 ? 'it' : 'them'}, or correct the spelling in the query.
        </span>
      )}
      {idle.length > 0 && (
        <span className="field-hint">
          {idle.map(braced).join(', ')} {idle.length === 1 ? 'is' : 'are'} declared but not named in the SQL, so{' '}
          {idle.length === 1 ? 'its value changes' : 'their values change'} nothing yet.
        </span>
      )}
    </div>
  );
}

/* What one validation uses, where that is not what the library configured.
 *
 * The configured value is beside the box rather than only in it: the question
 * being answered is "what does this customer call it instead", and that needs
 * both. A row left as the configured value sends nothing, so the rule's own
 * value goes on applying there even if somebody edits it later. */
export function BindValues({
  binds,
  values,
  onChange,
  label,
  hint,
}: {
  binds: RuleBind[];
  values: Values;
  onChange: (values: Values) => void;
  /** What this set of values is for: "this test", "this workspace". */
  label: string;
  hint?: string;
}) {
  if (!binds.length) return null;
  const set = (name: string, value: string) => onChange({ ...values, [name]: value });
  const clear = (name: string) =>
    onChange(Object.fromEntries(Object.entries(values).filter(([held]) => held !== name)));

  return (
    <section className="bind-values" aria-label={`Bind variables for ${label}`}>
      <div className="bind-values-head">
        <b>Values for {label}</b>
        {hint && <span className="field-hint">{hint}</span>}
      </div>
      {binds.map((bind) => {
        const overridden = bind.name in values;
        return (
          <div className="bind-value" key={bind.name}>
            <div className="bind-value-what">
              <span className="mono">{braced(bind.name)}</span>
              <span className="field-hint">{bind.description || KIND_LABEL[bind.kind]}</span>
            </div>
            <input
              aria-label={`${bind.name} for ${label}`}
              className="mono"
              value={overridden ? values[bind.name]! : bind.value}
              onChange={(e) => set(bind.name, e.target.value)}
              placeholder={PLACEHOLDER[bind.kind]}
            />
            <div className="bind-value-note">
              {overridden ? (
                <>
                  <span className="field-hint">
                    Configured: <span className="mono">{bind.value || '(empty)'}</span>
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => clear(bind.name)}>
                    Use configured
                  </Button>
                </>
              ) : (
                <span className="field-hint">The value configured in the library</span>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}
