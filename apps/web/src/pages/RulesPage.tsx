/* The rule library. Anyone on staff writes rules, by hand or by describing
 * them to Claude; "Test" runs the SQL in the sandbox and moves a draft to
 * awaiting approval; an administrator approves or sends it back.
 *
 * Besides the SQL, a rule says what its findings mean. That is one choice
 * and not two: an error leaves the record out of the load, a warning loads it
 * and reports it as information. The reason shown for each flagged record is
 * free text in which {stg_person_name.person_number} - table and column, as
 * the SQL beside it reads one - stands for that column's value. */

import {
  Button,
  ConfirmModal,
  cx,
  EmptyNote,
  Modal,
  PageHeader,
  Panel,
  StatePill,
  TableWrap,
  Tag,
  UserChip,
} from '@charlie/ui';
import { Fragment, useRef, useState, type FormEvent } from 'react';

import { useSignedIn, type Me } from '../api/auth';
import {
  flattenCatalog,
  useApproveRule,
  useCatalog,
  useCreateRule,
  useDeleteRule,
  useRejectRule,
  useRules,
  useTestRule,
  useWorkspaces,
  useUpdateRule,
  type ComponentPath,
  type Rule,
  type RuleCheck,
  type RuleSeverity,
} from '../api/core';
import {
  formatSql,
  trialSql,
  useAiStatus,
  useRuleSchema,
  verifySql,
  writeRule,
  type NlpDraft,
  type SchemaColumn,
  type SchemaColumnKind,
  type SchemaTable,
  type SqlTrial,
  type SqlVerdict,
} from '../api/runs';
import { ComponentPicker } from '../features/rules/ComponentPicker';
import { SqlEditor, type SqlEditorHandle } from '../features/rules/SqlEditor';
import { WILDCARD } from '../features/rules/sqlText';
import { reachLabel, reachOf, same, type Reach } from '../features/rules/reach';
import { duration, errorText, formatStamp, plural, relTime } from '../lib/format';
import { useElapsed } from '../lib/useElapsed';
import { PageState } from '../lib/Loading';
import { SaveLine } from '../lib/SaveLine';
import { useAutosave } from '../lib/useAutosave';
import { quietly, useRun } from '../lib/useRun';

/** A heading inside a long form, so a dialog of eight fields reads as the
 *  four questions it actually asks. Spans the grid; the first one carries no
 *  rule above it. */
function FormSection({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="form-section">
      <h3>{title}</h3>
      {hint && <p>{hint}</p>}
    </div>
  );
}

/* What a rule's findings mean, as the two cards that choose it. One choice
 * and not two: an error leaves the record out of the load, a warning loads
 * it, and what happens to the record is not a second question. */
const SEVERITIES: { id: RuleSeverity; title: string; note: string }[] = [
  {
    id: 'error',
    title: 'Error — leave the record out',
    note: 'The flagged record is kept out of the .dat and listed on the error report as an error. The rest of the component still loads, and validation passes, saying how many it left out.',
  },
  {
    id: 'warning',
    title: 'Warning — load it anyway',
    note: 'The flagged record loads, and is listed on the error report as information. Validation passes.',
  },
];

/* When a rule last passed a test, and what that test read.
 *
 * "Configured" and "Approved" say a test passed at some point and nothing
 * about when, or against what. Those are different facts: a rule proved
 * against the empty tables its schema describes has been proved to compile,
 * and one proved against a workspace's rows was proved against data - which
 * has since been loaded, wiped and replaced a few times. The reviewer
 * approving it could see neither. */
function LastTested({ rule }: { rule: Rule }) {
  if (!rule.testedAt) {
    return <span className="dim">never tested</span>;
  }
  const where = rule.testedWorkspaceName || 'test rows';
  return (
    <span title={`${formatStamp(rule.testedAt)}${rule.testedBy ? ` by ${rule.testedBy}` : ''}`}>
      tested {relTime(rule.testedAt)} against <b>{where}</b>
    </span>
  );
}

const STATE_LABEL: Record<Rule['status'], string> = {
  draft: 'Draft',
  configured: 'Configured',
  approved: 'Approved',
};

/** Authors manage their own rules until approval; admins manage any. */
function canEdit(me: Me, rule: Rule): boolean {
  if (me.role === 'admin') return true;
  return rule.authorId === me.id && rule.status !== 'approved';
}

function RuleEditor({ rule, entries, onClose }: { rule?: Rule; entries: ComponentPath[]; onClose: () => void }) {
  const create = useCreateRule();
  const update = useUpdateRule();
  const run = useRun();
  const [name, setName] = useState(rule?.name ?? '');
  const [description, setDescription] = useState(rule?.description ?? '');
  const [reach, setReach] = useState<Reach>(() =>
    rule
      ? reachOf(rule)
      : {
          scope: 'component',
          componentId: entries[0]?.component.id ?? null,
          businessObjectId: null,
          moduleId: null,
        },
  );
  // The component the assistant writes against, and the one the reason's
  // attributes come from. A wider rule has none of its own.
  const componentId = reach.componentId ?? entries[0]?.component.id ?? 0;
  const [sql, setSql] = useState(rule?.sql ?? '');
  // One choice, not two. An error leaves the record out of the load and a
  // warning loads it, so what happens to the record is not a second question
  // - it was two dropdowns that could contradict each other.
  const [severity, setSeverity] = useState<RuleSeverity>(rule?.severity ?? 'error');
  const includeInDat = severity !== 'error';
  const [reason, setReason] = useState(rule?.reason ?? '');
  // Trying the SQL in the box against a workspace's rows, before it is a rule
  // at all: the records it catches are what tells the author it is right.
  const [trialWorkspace, setTrialWorkspace] = useState<number | null>(null);
  const [trialComponent, setTrialComponent] = useState<number | null>(null);
  const [trial, setTrial] = useState<SqlTrial | null>(null);
  const [trying, setTrying] = useState(false);
  const [trialOpen, setTrialOpen] = useState(false);
  const busy = create.isPending || update.isPending;
  const sqlChanged = !!rule && sql.trim() !== rule.sql;
  const moved = !!rule && !same(reach, reachOf(rule));
  const ai = useAiStatus();
  // Describing a new rule to Claude is offered when the assistant is on, and
  // only for one component: it is prompted with that component's own tables,
  // so it writes SQL that names them. A wider rule reads `staging` instead
  // and is written by hand.
  const canDescribe = !rule && !!ai.data?.configured && reach.scope === 'component';
  const [mode, setMode] = useState<'describe' | 'sql'>('describe');
  const describing = canDescribe && mode === 'describe';
  const [draft, setDraft] = useState<NlpDraft | null>(null);
  const [writing, setWriting] = useState(false);
  // How many times the model may be asked again with its own errors.
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const waited = useElapsed(startedAt, writing);
  const [verdict, setVerdict] = useState<SqlVerdict | null>(null);
  const [showTables, setShowTables] = useState(false);
  const [formatting, setFormatting] = useState(false);
  const sqlBox = useRef<SqlEditorHandle | null>(null);
  // Always fetched, not only when the tables are shown: the reason offers the
  // attribute names to insert, and refuses any other.
  const schema = useRuleSchema(reach);

  function write() {
    setWriting(true);
    setStartedAt(new Date().toISOString());
    quietly(
      run(() => writeRule(componentId, description))
        .then((d) => {
          setDraft(d);
          setSql(d.sql);
          setVerdict(d.verification);
        })
        .finally(() => setWriting(false)),
    );
  }

  // What a reason may name. The SQL's own output columns are the honest
  // answer at every level: they are what the run has in hand for a flagged
  // record. A rule written for one component can be offered that component's
  // columns before any SQL exists, but a wider one cannot - the component it
  // meets decides what it has, so offering the catalog's columns there would
  // name things the rule may never see.
  // Qualified with the table they are in, which is how the SQL beside the
  // reason reads a column and the only spelling that says where the value
  // comes from. The bare column still renders, for the rules written with it.
  const table = schema.data?.stagingTable ?? '';
  const columns = verdict?.outputs.length
    ? verdict.outputs
    : reach.scope === 'component'
      ? (schema.data?.attributes ?? [])
      : [];
  const tokens = table ? columns.map((column) => `${table}.${column}`) : columns;

  /** The wildcard as a chip, where the caret is. The box owns the caret, so
   *  it is the box that puts it in; here is only the button that asks. */
  function insertWildcard() {
    sqlBox.current?.insertWildcard();
    setVerdict(null);
  }

  /** The query laid out, by the same parser that checks it. Nothing is
   *  guessed at: SQL it cannot read comes back as the error it is, and the
   *  box is left exactly as it was. */
  function format() {
    if (!sql.trim()) return;
    setFormatting(true);
    quietly(
      run(() => formatSql(sql), 'Formatted')
        .then((laid) => {
          setSql(laid.sql);
          setVerdict(null);
        })
        .finally(() => setFormatting(false)),
    );
  }

  /* The part of a rule that saves itself.
   *
   * What it is called, what it checks, what a finding means and what to say
   * about one: all of them edits to a rule that already exists, none of them
   * changing what the rule reads. They save as each field is left, and as the
   * dialog closes.
   *
   * The SQL and the reach are not here. Saving either sends an approved rule
   * back to draft and clears the stamp saying when it last passed, which is
   * not something to do to somebody halfway through a thought - so those keep
   * the button, and the button says what it will cost. */
  const settings = { name: name.trim(), description, severity, includeInDat, reason };
  const auto = useAutosave({
    initial: rule
      ? {
          name: rule.name,
          description: rule.description,
          severity: rule.severity,
          includeInDat: rule.includeInDat,
          reason: rule.reason,
        }
      : settings,
    can: (values) => (values.name ? '' : 'a rule needs a name'),
    save: (values) => update.mutateAsync({ id: rule?.id ?? 0, ...values }),
  });
  // A new rule has nothing to save into yet; it is created by the button.
  const autosaves = !!rule && rule.scope !== 'common';
  const keep = (next: Partial<typeof settings> = {}) => {
    if (autosaves) auto.flush({ ...settings, ...next });
  };

  function check() {
    verifySql(reach, sql)
      .then(setVerdict)
      .catch((err: unknown) =>
        setVerdict({ ok: false, errors: [errorText(err)], warnings: [], tables: [], reach: 0, fits: [], outputs: [] }),
      );
  }

  function tryRows() {
    if (trialWorkspace === null) return;
    setTrying(true);
    trialSql(reach, sql, trialWorkspace, trialComponent)
      .then(setTrial)
      .catch((err: unknown) =>
        setTrial({
          ok: false,
          errors: [errorText(err)],
          warnings: [],
          tables: [],
          workspaceName: '',
          component: '',
          transformed: 0,
          records: 0,
          flagged: 0,
          columns: [],
          sample: [],
          capped: false,
        }),
      )
      .finally(() => setTrying(false));
  }

  /** Closing is not cancelling for a rule that already exists: what was
   *  typed and not yet left is written on the way out. */
  function close() {
    keep();
    onClose();
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    quietly(
      run(
        () =>
          rule
            ? update.mutateAsync({
                id: rule.id,
                name,
                description,
                severity,
                includeInDat,
                reason,
                ...(sqlChanged ? { sql } : {}),
                // Only when it has actually moved: sending a reach that is
                // the one it already has would send it back to draft for
                // nothing.
                ...(moved ? reach : {}),
              })
            : create.mutateAsync({
                name,
                description,
                ...reach,
                sql,
                severity,
                includeInDat,
                reason,
                generatedBy: draft && sql.trim() === draft.sql.trim() ? 'claude' : 'manual',
              }),
        rule ? `Saved "${name.trim()}"` : `Added "${name.trim()}" as a draft`,
      ).then(onClose),
    );
  }

  return (
    <>
      <Modal
        open
        size="large"
        onOpenChange={(open) => !open && close()}
        title={rule ? `Edit ${rule.name}` : 'New rule'}
        // Where an edited rule says it is saved. A new one has nowhere to
        // save to yet, so it says nothing and keeps its button.
        footLeft={autosaves ? <SaveLine state={auto.state} idle="Saves as you leave each field" /> : undefined}
        foot={
          <>
            <Button onClick={close}>{rule ? 'Close' : 'Cancel'}</Button>
            {/* The one thing left for a button: SQL and reach are what send a
                rule back to draft, so they are committed on purpose. */}
            {(!rule || sqlChanged || moved) && (
              <Button variant="primary" onClick={() => submit()} disabled={busy || !name.trim() || !sql.trim()}>
                {rule ? 'Save the SQL' : 'Add rule'}
              </Button>
            )}
          </>
        }
      >
        <form className="form-grid" onSubmit={submit}>
          {/* The dialog asks four things, in the order somebody thinks them:
              what the rule is, where it runs, what it checks for, and what a
              finding means. It was one run of eight fields, which read as
              eight unrelated questions. */}
          <FormSection title="The rule" />
          <div className="form-field full">
            <label htmlFor="r_name">Rule name</label>
            <input
              id="r_name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => keep()}
              placeholder="Person number required"
              autoFocus
            />
          </div>
          {!describing && (
            <div className="form-field full">
              <label htmlFor="r_desc">What it checks</label>
              <input
                id="r_desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                onBlur={() => keep()}
                placeholder="Person number must always be present"
              />
            </div>
          )}
          <FormSection
            title="Where it runs"
            hint={
              rule?.scope === 'common'
                ? undefined
                : 'A module, one of its business objects, or a single component \u2014 narrow it as far as you mean to.'
            }
          />
          <ComponentPicker
            entries={entries}
            value={reach}
            // A built-in rule is generated for each component as it runs: there
            // is nothing to move it to. Anything else can be refiled.
            readOnly={rule?.scope === 'common'}
            onChange={(next) => {
              setReach(next);
              setVerdict(null);
            }}
          />
          {rule?.scope !== 'common' && (
            <div className="form-field full">
              <span className="field-hint">
                {reach.scope === 'component' ? (
                  <>
                    The SQL reads <span className="mono">{table || 'that component\u2019s own table'}</span>.
                  </>
                ) : (
                  <>
                    The SQL reads <span className="mono">staging</span> — the component being validated — and runs
                    wherever the columns it names are loaded.
                  </>
                )}
              </span>
              {moved && (
                <span className="field-hint is-warn">
                  Moving it is as material as changing the SQL — the same query reads other rows — so the rule goes back
                  to draft, to be tested and approved again.
                </span>
              )}
            </div>
          )}
          <FormSection
            title="What it checks for"
            hint="One PostgreSQL SELECT that returns the offending rows. It is checked when you save."
          />
          {canDescribe && (
            <div className="form-field full">
              <div className="segmented" role="group" aria-label="How to write the SQL">
                {(
                  [
                    ['describe', 'NLP'],
                    ['sql', 'Write SQL'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={cx('seg-item', mode === id && 'active')}
                    aria-pressed={mode === id}
                    onClick={() => setMode(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {describing ? (
            <div className="form-field full">
              <div className="assist">
                <div className="assist-head">
                  <span className="spark" aria-hidden="true">
                    ✦
                  </span>
                  <b>Describe the rule in plain English</b>
                </div>
                <label htmlFor="r_desc" className="visually-hidden">
                  What it checks
                </label>
                <textarea
                  id="r_desc"
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="e.g. Person number must always be present"
                />
                <span className="field-hint">
                  This is the rule&apos;s description too. The SQL is verified against this component&apos;s schema and
                  run against test rows before you see it; anything wrong goes back to the model, which tries again.
                </span>
                <div className="assist-row">
                  <Button variant="primary" onClick={write} disabled={writing || description.trim().length < 3}>
                    {writing ? 'Writing and testing…' : 'Write and test the SQL'}
                  </Button>
                </div>

                {writing && (
                  <div className="ref-batch is-running is-single nlp-progress">
                    <div className="ref-batch-head">
                      <span className="ref-dot" aria-hidden="true" />
                      <span className="ref-batch-title">Writing, then running it against test rows</span>
                      <span className="ref-batch-count">{duration(waited)}</span>
                    </div>
                    <div className="ref-batch-bar" role="progressbar" aria-label="Writing and testing the SQL">
                      <div className="ref-batch-fill" style={{ width: '100%' }} />
                    </div>
                    <div className="ref-batch-note">
                      Each attempt is a round trip to the model and a run in the sandbox, so this can take a minute or
                      two. How many attempts it gets is the model&apos;s own setting, on the AI assistant page.
                    </div>
                  </div>
                )}

                {draft && (
                  <>
                    <div className={cx('verdict', draft.ok ? 'ok' : 'err')}>
                      {draft.ok
                        ? `Verified and run against ${plural(draft.testRows, 'test row')} in ${plural(
                            draft.rounds.length,
                            'attempt',
                          )}.`
                        : `Still not right after ${plural(draft.rounds.length, 'attempt')}. Reword the description, or edit the SQL yourself.`}
                    </div>
                    {/* The trail, not just the winner: when nothing worked it is
                      the only thing that says why, and when something did it
                      shows what the model had to correct. */}
                    {draft.rounds.length > 1 || !draft.ok ? (
                      <ol className="nlp-rounds">
                        {draft.rounds.map((r) => (
                          <li key={r.attempt} className={cx('nlp-round', r.ok ? 'is-ok' : 'is-bad')}>
                            <div className="nlp-round-head">
                              <span className="nlp-round-n">Attempt {r.attempt}</span>
                              <Tag mono>{r.model}</Tag>
                              {r.ok ? (
                                <span className="nlp-round-note">
                                  ran · flagged {r.findings ?? 0} of {draft.testRows}
                                </span>
                              ) : (
                                <span className="nlp-round-note is-bad">{r.errors[0]}</span>
                              )}
                            </div>
                          </li>
                        ))}
                      </ol>
                    ) : null}
                    <div className="assist-out">
                      <Tag mono>{draft.model}</Tag> <span className="why">{draft.explanation}</span>
                    </div>
                  </>
                )}
              </div>
            </div>
          ) : null}
          <div className="form-field full">
            {/* The box, its label and its actions as one framed editor. They
                were a label, a plain textarea, a paragraph and a row of
                buttons stacked loose, so nothing said the buttons acted on
                the box above them. */}
            <div className="sql-editor">
              <div className="sql-editor-head">
                {/* Not a <label>: the box is a contenteditable, which a label
                    cannot be for. It carries the name itself (aria-label). */}
                <span className="sql-editor-title">SQL</span>
                <div className="sql-editor-tools">
                  <button
                    type="button"
                    className="tag tag-btn mono"
                    onClick={insertWildcard}
                    title={`Put ${WILDCARD} in as a chip — the table holding the rows being validated`}
                  >
                    {WILDCARD}
                  </button>
                  <Button size="sm" onClick={format} disabled={!sql.trim() || formatting}>
                    {formatting ? 'Formatting…' : 'Format'}
                  </Button>
                  <Button size="sm" aria-haspopup="dialog" onClick={() => setShowTables(true)}>
                    Show tables
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => {
                      check(); // the static read, for the reason's column tokens
                      setTrialOpen(true);
                    }}
                    disabled={!sql.trim()}
                  >
                    Test SQL
                  </Button>
                </div>
              </div>
              <SqlEditor
                id="r_sql"
                value={sql}
                handle={sqlBox}
                onChange={(next) => {
                  setSql(next);
                  setVerdict(null);
                }}
                placeholder={'SELECT line_number, person_number\nFROM stg_person_name\nWHERE person_number IS NULL'}
              />
              {/* What the box holds, said plainly: a query is a thing with a
                  length, and the dialect it is read as is not a guess. */}
              <div className="sql-editor-foot">
                <span>{plural(sql ? sql.split('\n').length : 0, 'line')}</span>
                <span>PostgreSQL</span>
              </div>
            </div>
            <span className="field-hint">
              The <span className="mono">{WILDCARD}</span> chip stands for{' '}
              <span className="mono">{table || 'staging'}</span> — the table of whichever component the rule runs
              against — so moving or widening the rule needs no edit here.
              {reach.scope !== 'component' &&
                !!ai.data?.configured &&
                ' Claude writes SQL for one component, so this one is yours.'}
            </span>
            {sqlChanged && rule?.status !== 'draft' && (
              <span className="field-hint is-warn">
                Changing the SQL sends the rule back to draft; it has to be tested and approved again.
              </span>
            )}
          </div>
          <FormSection title="What a finding means" />
          <div className="form-field full">
            {/* Two choices with consequences, as two cards that say what the
                consequence is. They were one dropdown whose second option
                ran to twelve words and was cut off by the box. */}
            <span className="field-label" id="r_severity">
              Validation type
            </span>
            <div className="choice-cards" role="radiogroup" aria-labelledby="r_severity">
              {SEVERITIES.map((choice) => (
                <label key={choice.id} className={cx('choice-card', severity === choice.id && 'is-chosen')}>
                  <input
                    type="radio"
                    name="r_severity"
                    value={choice.id}
                    checked={severity === choice.id}
                    onChange={() => {
                      setSeverity(choice.id);
                      // A radio is chosen, not typed: there is no leaving it.
                      keep({ severity: choice.id, includeInDat: choice.id !== 'error' });
                    }}
                  />
                  <span className="choice-card-text">
                    <b>{choice.title}</b>
                    <span>{choice.note}</span>
                  </span>
                </label>
              ))}
            </div>
            {severity === 'error' && (
              <span className="field-hint">
                The SQL has to return <span className="mono">line_number</span>: it is how the record is identified.
              </span>
            )}
            {rule && rule.severity === 'error' && rule.includeInDat && (
              <span className="field-hint">
                This rule was saved when the two were separate choices, and still loads the records it flags — which is
                why it stops the component being validated at all. Saving now leaves them out, which is what Error
                means, and the rest of the load goes ahead.
              </span>
            )}
          </div>
          <div className="form-field full">
            <label htmlFor="r_reason">Reason for failure</label>
            <textarea
              id="r_reason"
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onBlur={() => keep()}
              placeholder="{stg_person_name.person_number} has no last name, so the record cannot be loaded."
            />
            <span className="field-hint">
              Optional, and shown against each flagged record. Put <span className="mono">{'{table.column}'}</span> in
              the sentence and that record&apos;s value is filled in; the SQL has to return the columns you name.
            </span>
            {tokens.length > 0 ? (
              // Chips rather than buttons: they put a token into the sentence
              // above, which is what the wildcard chip over the SQL does too.
              <div className="token-row" role="group" aria-label="Columns to put in the reason">
                <span className="field-hint">Insert</span>
                {tokens.map((column) => (
                  <button
                    key={column}
                    type="button"
                    className="tag tag-btn mono"
                    onClick={() => {
                      const next = `${reason}{${column}}`;
                      setReason(next);
                      keep({ reason: next });
                    }}
                  >
                    {`{${column}}`}
                  </button>
                ))}
              </div>
            ) : (
              <span className="field-hint">
                {reach.scope === 'component'
                  ? 'Check the SQL to see which of its columns you can name here.'
                  : 'This rule runs against whichever component is being validated, so what it can name is whatever its own SELECT returns \u2014 check the SQL to list them.'}
              </span>
            )}
          </div>
          <button type="submit" hidden />
        </form>
      </Modal>
      {trialOpen && (
        <SqlTrialBox
          name={name}
          reach={reach}
          entries={entries}
          verdict={verdict}
          workspaceId={trialWorkspace}
          setWorkspaceId={setTrialWorkspace}
          componentId={trialComponent}
          setComponentId={setTrialComponent}
          running={trying}
          onRun={tryRows}
          trial={trial}
          onClose={() => setTrialOpen(false)}
        />
      )}
      {showTables && (
        <SchemaTablesBox
          reach={reach}
          entries={entries}
          tables={schema.data?.tables}
          stagingTable={table}
          error={schema.error ? schema.error.message : ''}
          onClose={() => setShowTables(false)}
        />
      )}
    </>
  );
}

/* What a rule here may read, in its own dialog over the one being written.
 *
 * It used to open inside the editor, under the SQL box: a dozen tables and
 * their columns unrolled between the query and the rest of the form, so
 * reading a column name meant scrolling past it to get back to the box it
 * was wanted in, and the fields below it moved while somebody was reading.
 * A dialog of its own keeps the rule where it was and gives the tables the
 * room they need - which is what a reference is for.
 */
function SchemaTablesBox({
  reach,
  entries,
  tables,
  stagingTable,
  error,
  onClose,
}: {
  reach: Reach;
  entries: ComponentPath[];
  tables?: SchemaTable[];
  stagingTable: string;
  error: string;
  onClose: () => void;
}) {
  const where = reachLabel(reach, entries);
  /* The component's own table, and nothing else.
   *
   * The reference tables the pod fills - the lookups, the HCM entities
   * already live there, the table each library report writes - were listed
   * here too, which made a dozen tables to read past to reach the one the
   * rule is about. They are still there to be joined: what a rule may name
   * has not changed, only what this dialog puts in front of somebody looking
   * up a column of the component they are writing about. */
  const own = (tables ?? []).filter((t) => t.name === stagingTable || !t.reference);
  return (
    <Modal
      open
      size="large"
      onOpenChange={(open) => !open && onClose()}
      title={where ? `Columns — ${where.name}` : 'The columns a rule here reads'}
      foot={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <p className="pick-intro">
        The rows being validated, column by column — the table the chip in the SQL box reads, whichever component the
        rule meets.
      </p>
      {tables ? (
        <SchemaTables tables={own} stagingTable={stagingTable} />
      ) : (
        <p className="field-hint">{error || 'Loading…'}</p>
      )}
    </Modal>
  );
}

/* The tables a rule may read, as tables.

 * This was the CREATE TABLE text the assistant is given, which is the wrong
 * reader: an author wants to know what a column is called and what goes in
 * it, and was being handed SQL to parse by eye. Same columns, in rows, with
 * the template's own first and the fifteen flexfield slots after them -
 * mostly empty in any one workspace, and no reason to read before the
 * columns the component actually brings. */
const GROUPS: { kind: SchemaColumnKind; title: string; note: string }[] = [
  { kind: 'load', title: 'The load', note: 'Written by the console for every row.' },
  { kind: 'template', title: 'Template columns', note: "The component's own attributes." },
  {
    kind: 'flex',
    title: 'Flexfield columns',
    note: 'Fifteen slots; what lands in each is decided per workspace.',
  },
  { kind: 'data', title: '', note: '' },
];

function SchemaTables({ tables, stagingTable }: { tables: SchemaTable[]; stagingTable: string }) {
  return (
    <div className="rule-schema hint-gap">
      {tables.map((table) => (
        // The rows being validated are also what the wildcard names, so the
        // table says so where somebody is reading its columns to write SQL.
        <SchemaTableView key={table.name} table={table} wildcard={table.name === stagingTable} />
      ))}
    </div>
  );
}

function SchemaTableView({ table, wildcard }: { table: SchemaTable; wildcard: boolean }) {
  // The empty slots are gathered into one line. A workspace fills two or
  // three of the fifteen, and thirteen rows reading "spare slot" would push
  // the columns somebody came to read off the screen.
  const spare = table.columns.filter((c) => c.kind === 'flex' && !c.attribute);
  const shown = table.columns.filter((c) => !spare.includes(c));
  const groups = GROUPS.map((g) => ({ ...g, columns: shown.filter((c) => c.kind === g.kind) })).filter(
    (g) => g.columns.length > 0 || (g.kind === 'flex' && spare.length > 0),
  );
  const flexes = table.columns.filter((c) => c.kind === 'flex').length;
  const filled = flexes - spare.length;
  // A reference table's columns are the pod's own and say nothing beyond
  // their name and type, and a column of dashes is worse than no column.
  const says = table.columns.some((c) => holds(c));
  return (
    <section className="rule-schema-table">
      <h4>
        <span className="mono">{table.name}</span>
        {table.reference && <Tag>reference</Tag>}
        {wildcard && <Tag mono>{WILDCARD}</Tag>}
      </h4>
      <p className="field-hint">
        {table.description}
        {wildcard && ` Writing ${WILDCARD} in the SQL reads this table, whichever component is being validated.`}
      </p>
      <TableWrap label={`Columns of ${table.name}`}>
        <table className="table rule-schema-cols">
          <thead>
            <tr>
              <th>Column</th>
              <th>Type</th>
              {says && <th>What it holds</th>}
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => (
              <Fragment key={group.kind}>
                {group.title && (
                  <tr className="schema-group">
                    <th colSpan={says ? 3 : 2} scope="colgroup">
                      {group.title}
                      <span className="dim">
                        {group.kind === 'flex' ? `${filled} of ${flexes} in use` : group.note}
                      </span>
                    </th>
                  </tr>
                )}
                {group.columns.map((column) => (
                  <tr key={column.name}>
                    <td className="mono">
                      {column.name}
                      {column.key && <Tag>user key</Tag>}
                      {column.required && !column.key && <Tag>required</Tag>}
                    </td>
                    <td className="mono dim">{column.type}</td>
                    {says && <td>{holds(column) || <span className="dim">–</span>}</td>}
                  </tr>
                ))}
                {group.kind === 'flex' && spare.length > 0 && (
                  <tr className="is-spare">
                    <td className="mono">{spare.map((c) => c.name).join(', ')}</td>
                    <td className="mono">{spare[0]?.type}</td>
                    {says && <td>{plural(spare.length, 'spare slot')} — nothing is in them here</td>}
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </section>
  );
}

/** What to say a column holds: its attribute where it has one, and whatever
 *  the note adds beyond the two tags already shown beside the name. */
function holds(column: SchemaColumn): string {
  const said = column.note
    .split(', ')
    .filter((n) => n && n !== 'user key' && n !== 'required by HDL' && !n.startsWith('flexfield'));
  return [column.attribute, ...said].filter(Boolean).join(' — ');
}

/* Testing the SQL in the box: its own dialog over the rule being written.
 *
 * Checking says the SQL reads; this says what it does. The rows are a
 * workspace's own - the rows a validation run reads - and a component with
 * none staged is transformed first, because SQL that fails on a missing table
 * says nothing about the rule. */
function SqlTrialBox({
  name,
  reach,
  entries,
  verdict,
  workspaceId,
  setWorkspaceId,
  componentId,
  setComponentId,
  running,
  onRun,
  trial,
  onClose,
}: {
  name: string;
  reach: Reach;
  entries: ComponentPath[];
  verdict: SqlVerdict | null;
  workspaceId: number | null;
  setWorkspaceId: (id: number | null) => void;
  componentId: number | null;
  setComponentId: (id: number | null) => void;
  running: boolean;
  onRun: () => void;
  trial: SqlTrial | null;
  onClose: () => void;
}) {
  return (
    <Modal
      open
      size="large"
      onOpenChange={(open) => !open && onClose()}
      title={name ? `Test the SQL — ${name}` : 'Test the SQL'}
      foot={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <p className="pick-intro">
        Choose the workspace whose rows to run this against. What it flags there is what it would flag in a validation
        run.
      </p>
      <RowsPicker
        reach={reach}
        entries={entries}
        workspaceId={workspaceId}
        setWorkspaceId={setWorkspaceId}
        componentId={componentId}
        setComponentId={setComponentId}
        running={running}
        onRun={onRun}
      />
      {trial ? (
        <TrialVerdict
          name={name}
          ok={trial.ok}
          errors={trial.errors}
          warnings={trial.warnings}
          tables={trial.tables}
          found={trial}
        />
      ) : (
        verdict && <Verdict verdict={verdict} />
      )}
    </Modal>
  );
}

function Verdict({ verdict }: { verdict: SqlVerdict }) {
  // What a wider rule's author cannot know any other way: how much of its
  // reach it actually fits, which depends on the columns it happens to name.
  const fit = verdict.reach > 0 && (
    <div className="hint-gap">
      Fits {verdict.fits.length} of {plural(verdict.reach, 'component')} in reach
      {verdict.fits.length > 0 && `: ${verdict.fits.join(', ')}`}.
    </div>
  );
  if (verdict.errors.length) {
    return (
      <div className="verdict err" role="status">
        <b>Can&apos;t be saved</b>
        <ul>
          {verdict.errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      </div>
    );
  }
  if (verdict.warnings.length) {
    return (
      <div className="verdict warn" role="status">
        <b>Worth a look</b>
        <ul>
          {verdict.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
        {fit}
      </div>
    );
  }
  return (
    <div className="verdict ok" role="status">
      <b>Looks right</b>
      Reads {verdict.tables.join(', ') || 'no table'}; every table and column exists.
      {fit}
    </div>
  );
}

/** What a rule was written for, as the library lists it. */
function Written({ rule, entries }: { rule: Rule; entries: ComponentPath[] }) {
  const label = reachLabel(reachOf(rule), entries);
  if (!label) return <>unknown</>;
  return (
    <>
      {label.trail}
      <span className="mono">{label.name}</span>
    </>
  );
}

function SqlView({ rule, path, onClose }: { rule: Rule; path?: ComponentPath; onClose: () => void }) {
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={rule.name}
      foot={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {rule.scope === 'common' ? (
        <>
          <p className="pick-intro">
            {rule.description} — built in. Its SQL is generated for each component from that component&apos;s own
            attributes when it runs, so it fits any component. A run&apos;s detail shows the SQL it used.
          </p>
          <div className="code-block">-- generated per component ({rule.kind || 'built-in'})</div>
        </>
      ) : (
        <>
          <p className="pick-intro">
            {path && (
              <>
                Module <b>{path.module.name}</b> › {path.businessObject.name} › Component <b>{path.component.name}</b>
              </>
            )}
            {rule.description ? ` — ${rule.description}` : ''}
          </p>
          <div className="code-block">{rule.sql || '-- no SQL captured'}</div>
        </>
      )}
    </Modal>
  );
}

/** What a trial found, whether the SQL was saved as a rule or only typed. */
export interface Flagged {
  workspaceName: string;
  component: string;
  transformed: number;
  records: number;
  flagged: number;
  columns: string[];
  sample: string[][];
  capped: boolean;
}

/* Whose rows to try SQL on.
 *
 * A rule written wider than one component has to be told which component's
 * rows to read: it runs against each one in its reach, and they are different
 * tables with different columns. A component rule knows already. */
function RowsPicker({
  reach,
  entries,
  workspaceId,
  setWorkspaceId,
  componentId,
  setComponentId,
  running,
  onRun,
}: {
  reach: Reach;
  entries: ComponentPath[];
  workspaceId: number | null;
  setWorkspaceId: (id: number | null) => void;
  componentId: number | null;
  setComponentId: (id: number | null) => void;
  running: boolean;
  onRun: () => void;
}) {
  const workspaces = useWorkspaces();
  const wide = reach.scope !== 'component';
  // Only what the rule could actually run against: its business object's
  // components, its module's across them, or the catalog's.
  const inReach = entries.filter((e) =>
    reach.scope === 'business_object'
      ? e.businessObject.id === reach.businessObjectId
      : reach.scope === 'module'
        ? e.module.id === reach.moduleId
        : true,
  );
  const ready = workspaceId !== null && (!wide || componentId !== null);
  return (
    <div className="trial-pick">
      <div className="form-field">
        <label htmlFor="trialWorkspace">Rows to test against</label>
        <select
          id="trialWorkspace"
          value={workspaceId ?? ''}
          onChange={(e) => setWorkspaceId(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">Choose a workspace…</option>
          {(workspaces.data ?? []).map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </div>
      {wide && workspaceId !== null && (
        <div className="form-field">
          <label htmlFor="trialComponent">Whose rows</label>
          <select
            id="trialComponent"
            value={componentId ?? ''}
            onChange={(e) => setComponentId(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">Choose a component…</option>
            {inReach.map((entry) => (
              <option key={entry.component.id} value={entry.component.id}>
                {entry.businessObject.name} › {entry.component.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <Button variant="primary" disabled={running || !ready} onClick={onRun}>
        {running ? 'Running…' : 'Test against these rows'}
      </Button>
    </div>
  );
}

/* The records a rule flagged, in a dialog of their own over the one that ran
 * it. They are the answer somebody asked for - a count is not evidence - and
 * there can be fifty of them across a dozen columns, which is a table and not
 * a paragraph. */
function FlaggedRecords({ title, found, onClose }: { title: string; found: Flagged; onClose: () => void }) {
  return (
    <Modal
      open
      size="wide"
      onOpenChange={(open) => !open && onClose()}
      title={title ? `${title} — flagged records` : 'Flagged records'}
      foot={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <p className="pick-intro">
        {plural(found.flagged, 'record')} of {found.records} in {found.workspaceName} › {found.component}
        {found.capped && <> — the first {found.sample.length} are here</>}
      </p>
      <TableWrap label="Flagged records">
        <table className="table">
          <thead>
            <tr>
              {found.columns.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {found.sample.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => (
                  <td key={j} className="mono">
                    {cell || <span className="dim">–</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </Modal>
  );
}

/** What a trial said, with the records themselves a click away. */
function TrialVerdict({
  name,
  ok,
  errors,
  warnings,
  tables,
  found,
}: {
  name: string;
  ok: boolean;
  errors: string[];
  warnings: string[];
  tables: string[];
  found: Flagged | null;
}) {
  const [records, setRecords] = useState(false);
  const ran = found && found.workspaceName;
  return (
    <>
      <div className={`verdict ${ok ? 'ok' : 'err'}`}>
        <b>{ok ? 'It runs' : 'Did not pass'}</b>
        {!ok
          ? errors.join(' ')
          : ran
            ? `Ran against ${plural(found.records, 'record')} in ${found.workspaceName} › ${found.component}.`
            : `Read against the tables it names (${tables.join(', ')}): every table and column exists.`}
      </div>
      {found && found.transformed > 0 && (
        <div className="verdict warn">
          <b>Transformed first</b>
          {plural(found.transformed, 'row')} were transformed for {found.component}, which had none staged.
        </div>
      )}
      {ok && warnings.length > 0 && (
        <div className="verdict warn">
          <b>Worth a look</b>
          <ul>
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      {ok && ran && (
        <div className="trial-count">
          {found.flagged === 0 ? (
            <>Flagged nothing. Every record passed.</>
          ) : (
            <>
              Flagged <b>{plural(found.flagged, 'record')}</b> of {found.records}{' '}
              <Button size="sm" onClick={() => setRecords(true)}>
                Show the records
              </Button>
            </>
          )}
        </div>
      )}
      {records && found && <FlaggedRecords title={name} found={found} onClose={() => setRecords(false)} />}
    </>
  );
}

/* Trying a saved rule against real rows, and approving it on what they showed.
 *
 * Test used to run the SQL against empty copies of the tables it names, which
 * says it compiles and nothing whatever about what it would do to anybody's
 * data. Pick a workspace and it runs against that workspace's own staged rows
 * — the rows a validation run reads — and the records it flagged are a click
 * away. A component with nothing staged is transformed first, because SQL
 * that fails on a missing table says nothing about the rule.
 *
 * The approval is the same dialog: nobody should have to approve a rule they
 * have only watched compile. */
function RuleTrial({
  rule,
  mode,
  entries,
  onClose,
}: {
  rule: Rule;
  mode: 'test' | 'approve';
  entries: ComponentPath[];
  onClose: () => void;
}) {
  const test = useTestRule();
  const approve = useApproveRule();
  const run = useRun();
  const [workspaceId, setWorkspaceId] = useState<number | null>(null);
  const [componentId, setComponentId] = useState<number | null>(rule.componentId);
  const [result, setResult] = useState<RuleCheck | null>(null);

  const tryIt = () =>
    quietly(
      run(() =>
        test.mutateAsync({
          id: rule.id,
          ...(workspaceId === null ? {} : { workspaceId }),
          ...(componentId === null ? {} : { componentId }),
        }),
      ).then(setResult),
    );

  return (
    <Modal
      open
      size="large"
      onOpenChange={(open) => !open && onClose()}
      title={`${rule.name} — ${mode === 'approve' ? 'approve' : 'test'}`}
      foot={
        <>
          <Button onClick={onClose}>Close</Button>
          {mode === 'approve' && (
            <Button
              variant="primary"
              onClick={() =>
                quietly(
                  run(
                    () => approve.mutateAsync({ id: rule.id }),
                    (r) => `"${r.name}" approved — workspaces can use it now`,
                  ).then(onClose),
                )
              }
            >
              Approve
            </Button>
          )}
        </>
      }
    >
      <p className="pick-intro">
        {mode === 'approve' ? 'Approving this rule. Last ' : 'Last '}
        <LastTested rule={rule} />.
      </p>
      {rule.scope === 'common' ? (
        <p className="pick-intro">
          Built in: its SQL is generated for each component when it runs, from that component&apos;s own shape, so there
          is nothing here to try against a workspace.
        </p>
      ) : (
        <RowsPicker
          reach={reachOf(rule)}
          entries={entries}
          workspaceId={workspaceId}
          setWorkspaceId={setWorkspaceId}
          componentId={componentId}
          setComponentId={setComponentId}
          running={test.isPending}
          onRun={tryIt}
        />
      )}
      {result && (
        <TrialVerdict
          name={rule.name}
          ok={result.ok}
          errors={result.errors}
          warnings={result.warnings}
          tables={result.tables}
          found={result}
        />
      )}
      {result?.ok && mode === 'test' && result.status === 'configured' && (
        <p className="pick-intro">
          Now awaiting approval — an administrator has to approve it before a workspace can use it.
        </p>
      )}
      <div className="code-block">{rule.sql}</div>
    </Modal>
  );
}

function SendBack({ rule, onClose }: { rule: Rule; onClose: () => void }) {
  const reject = useRejectRule();
  const run = useRun();
  const [note, setNote] = useState('');
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Send back ${rule.name}`}
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!note.trim() || reject.isPending}
            onClick={() =>
              quietly(run(() => reject.mutateAsync({ id: rule.id, note }), 'Sent back to its author').then(onClose))
            }
          >
            Send back
          </Button>
        </>
      }
    >
      <div className="form-field full">
        <label htmlFor="rj_note">What needs changing?</label>
        <textarea
          id="rj_note"
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="e.g. Blank strings slip through — use btrim"
          autoFocus
        />
        <span className="field-hint">Goes back to {rule.authorName || 'its author'} as a draft with this note.</span>
      </div>
    </Modal>
  );
}

type Dialog =
  | { kind: 'new' }
  | { kind: 'edit' | 'sql' | 'sendBack' | 'delete'; rule: Rule }
  | { kind: 'trial'; rule: Rule; mode: 'test' | 'approve' };

export function RulesPage() {
  const me = useSignedIn();
  const rules = useRules();
  const catalog = useCatalog();
  const remove = useDeleteRule();
  const run = useRun();
  const [filter, setFilter] = useState('all');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);

  if (!rules.data || !catalog.data) return <PageState error={rules.error ?? catalog.error} />;
  const entries = flattenCatalog(catalog.data);
  const pathOf = (rule: Rule) => entries.find((e) => e.component.id === rule.componentId);
  const components = [...new Set(rules.data.map((r) => pathOf(r)?.component.name).filter(Boolean))].sort() as string[];

  const shown = rules.data.filter((r) => {
    if (filter === 'all') return true;
    if (filter === 'common' || filter === 'business_object' || filter === 'module' || filter === 'global') {
      return r.scope === filter;
    }
    if (filter === 'draft' || filter === 'configured' || filter === 'approved') return r.status === filter;
    return pathOf(r)?.component.name === filter;
  });
  const waiting = rules.data.filter((r) => r.status === 'configured').length;

  return (
    <div className="page">
      <PageHeader
        title="Rule library"
        intro={
          <>
            Checks that run before data loads. Tested and approved before use.
            {me.role === 'admin' && waiting > 0 && <b> {waiting} awaiting approval.</b>}
          </>
        }
        actions={
          <>
            <select
              className="tree-select page-select"
              aria-label="Show"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="all">Everything</option>
              <option value="common">Built-in rules</option>
              <option value="business_object">For a business object</option>
              <option value="module">For a module</option>
              <option value="global">For any component</option>
              <option value="draft">Draft</option>
              <option value="configured">Awaiting approval</option>
              <option value="approved">Approved</option>
              {components.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <Button variant="primary" onClick={() => setDialog({ kind: 'new' })}>
              + New rule
            </Button>
          </>
        }
      />
      <Panel>
        <div className="row-list">
          {shown.length ? (
            shown.map((rule) => {
              const editable = canEdit(me, rule);
              return (
                <div className="row-item" key={rule.id}>
                  <div className="row-main">
                    <div>
                      <div className="row-title">
                        {rule.name} {rule.scope === 'common' && <Tag>common</Tag>}
                        {rule.severity === 'warning' && <Tag>warning</Tag>}
                        {/* Only the pairing that is not what the severity
                            means: an error leaves its records out and a
                            warning keeps them, so neither is worth a tag. */}
                        {rule.severity === 'warning' && !rule.includeInDat && <Tag>not in .dat</Tag>}
                        {rule.severity === 'error' && rule.includeInDat && <Tag>loads anyway</Tag>}
                        <StatePill label={STATE_LABEL[rule.status]} />
                      </div>
                      <div className="row-meta">{rule.description || 'No description'}</div>
                      {rule.reason && <div className="row-meta mono">{rule.reason}</div>}
                      <div className="row-meta">
                        {rule.scope === 'common' ? (
                          'any component, built in'
                        ) : (
                          <Written rule={rule} entries={entries} />
                        )}{' '}
                        ·{' '}
                        {rule.usage ? `used ${plural(rule.usage, 'time')}` : <span className="dim">not used yet</span>}{' '}
                        · <UserChip name={rule.authorName || 'system'} admin={rule.authorName === 'admin'} />
                      </div>
                      <div className="row-meta">
                        <LastTested rule={rule} />
                      </div>
                      {rule.reviewNote && rule.status !== 'approved' && (
                        <div className="row-meta review-note">
                          Sent back by {rule.reviewedBy}: {rule.reviewNote}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="row-actions">
                    {rule.status !== 'approved' && (
                      <Button size="sm" onClick={() => setDialog({ kind: 'trial', rule, mode: 'test' })}>
                        Test
                      </Button>
                    )}
                    {me.role === 'admin' && rule.status === 'configured' && (
                      <>
                        {/* The same dialog as Test: the rows it flags are what
                            an approval should be given on. */}
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => setDialog({ kind: 'trial', rule, mode: 'approve' })}
                        >
                          Approve
                        </Button>
                        <Button size="sm" onClick={() => setDialog({ kind: 'sendBack', rule })}>
                          Send back
                        </Button>
                      </>
                    )}
                    {editable && rule.scope === 'component' && (
                      <Button size="sm" onClick={() => setDialog({ kind: 'edit', rule })}>
                        Edit
                      </Button>
                    )}
                    <Button size="sm" onClick={() => setDialog({ kind: 'sql', rule })}>
                      SQL
                    </Button>
                    {editable && rule.scope === 'component' && (
                      <Button size="sm" variant="danger" onClick={() => setDialog({ kind: 'delete', rule })}>
                        Delete
                      </Button>
                    )}
                  </div>
                </div>
              );
            })
          ) : (
            <EmptyNote
              action={
                <Button variant="primary" onClick={() => setDialog({ kind: 'new' })}>
                  + New rule
                </Button>
              }
            >
              {rules.data.length ? 'No rules match.' : 'No rules yet.'}
            </EmptyNote>
          )}
        </div>
      </Panel>

      {dialog?.kind === 'new' && <RuleEditor entries={entries} onClose={close} />}
      {dialog?.kind === 'edit' && <RuleEditor rule={dialog.rule} entries={entries} onClose={close} />}
      {dialog?.kind === 'sql' && <SqlView rule={dialog.rule} path={pathOf(dialog.rule)} onClose={close} />}
      {dialog?.kind === 'trial' && (
        <RuleTrial rule={dialog.rule} mode={dialog.mode} entries={entries} onClose={close} />
      )}
      {dialog?.kind === 'sendBack' && <SendBack rule={dialog.rule} onClose={close} />}
      {dialog?.kind === 'delete' && (
        <ConfirmModal
          open
          onOpenChange={(open) => !open && close()}
          title="Delete rule"
          confirmLabel="Delete rule"
          danger
          onConfirm={() => run(() => remove.mutateAsync(dialog.rule.id), 'Rule deleted')}
        >
          Delete <b>{dialog.rule.name}</b>?
          {dialog.rule.usage > 0 &&
            ` It is used in ${plural(dialog.rule.usage, 'workspace')} and will stop applying there.`}
        </ConfirmModal>
      )}
    </div>
  );
}
