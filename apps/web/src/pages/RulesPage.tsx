/* The rule library. Anyone on staff writes rules, by hand or by describing
 * them to Claude; "Test" runs the SQL in the sandbox and moves a draft to
 * awaiting approval; an administrator approves or sends it back.
 *
 * Besides the SQL, a rule says what its findings mean. That is one choice
 * and not two: an error leaves the record out of the load, a warning loads it
 * and reports it as information. The reason shown for each flagged record is
 * free text in which {PersonName.PersonNumber} - the table and the column,
 * named after the component and its attribute - stands for that column's
 * value. The quotes SQL needs are not wanted there: a reason is a sentence,
 * and its names are matched without case. */

import { FileDiffCard, ShimmerText, StatefulButton } from '@ashutoshswamy/smoui';
import { Button, ConfirmModal, cx, Modal, PageHeader, TableWrap, Tag, useToast } from '@charlie/ui';
import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';

import { useSignedIn } from '../api/auth';
import {
  flattenCatalog,
  rulesExportName,
  rulesExportText,
  useApproveRule,
  useApproveRules,
  useCatalog,
  useCreateRule,
  useDeleteRule,
  useDeleteRules,
  useRejectRule,
  useRules,
  useTestRule,
  useWorkspaces,
  useUpdateRule,
  type BindValues as BindValueMap,
  type ComponentPath,
  type Rule,
  type RuleBind,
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
import {
  bulkSaid,
  canClone,
  canManage,
  copyName,
  named,
  filterRules,
  NO_FILTERS,
  pickedRules,
  prunePicks,
  selectionFor,
  sortRules,
  NEWEST_FIRST,
  type RuleFilters,
  type RuleOrder,
} from '../features/rules/library';
import { RuleDetails, type RuleActions, type RuleTab } from '../features/rules/RuleDetails';
import { RuleExport } from '../features/rules/RuleExport';
import { RuleImport } from '../features/rules/RuleImport';
import { RuleStart } from '../features/rules/RuleStart';
import { RuleTable, type RuleRowActions } from '../features/rules/RuleTable';
import { SqlEditor, type SqlEditorHandle } from '../features/rules/SqlEditor';
import { BindValues, BindVariablesDialog } from '../features/rules/BindVariables';
import { bindsProblem, braced, declaring, nameProblem, undeclared } from '../features/rules/bindText';
import { briefFor } from '../features/rules/prompt';
import { ReasonBox, type ReasonBoxHandle } from '../features/rules/ReasonBox';
import { offersFor, stagingOf } from '../features/rules/reasonText';
import { LOOKUP_TABLE, WILDCARD } from '../features/rules/sqlText';
import { reachLabel, reachOf, same, type Reach } from '../features/rules/reach';
import { duration, errorText, formatStamp, plural, relTime } from '../lib/format';
import { useElapsed } from '../lib/useElapsed';
import { PageState } from '../lib/Loading';
import { PageKeys } from '../lib/ShortcutsProvider';
import { isFound, useFound } from '../lib/useFound';
import { SaveLine } from '../lib/SaveLine';
import { useAutosave } from '../lib/useAutosave';
import { quietly, useRun } from '../lib/useRun';
import { diffHunks, withDecisions, type DiffHunk } from '../lib/sqlDiff';
import { useReveal } from '../lib/useReveal';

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
    note: 'Kept out of the .dat and on the error report as an error. The rest of the component still loads.',
  },
  {
    id: 'warning',
    title: 'Warning — load it anyway',
    note: 'Loads anyway, and is on the error report as information.',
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

/** A trial that passed, and what it passed on: the query as it stood, the
 *  rows it read, and the workspace by name. Saving turns it into the rule's
 *  own test, so what is kept is what that test would have to be run against
 *  again - and enough to notice that the box has moved on since. */
interface Tried {
  sql: string;
  reach: Reach;
  workspaceId: number;
  componentId: number | null;
  workspaceName: string;
}

/* Writing a rule, editing one, or copying one.
 *
 * A copy is a new rule that starts as an old one: `copy.from` seeds every
 * field, `rule` stays unset, and so everything here is an edit to the copy
 * and the rule it was taken from is never touched. It is created by the
 * button like any other new rule - there is nothing to autosave into yet -
 * and it is created as a draft, whatever standing the original had: a query
 * about to be pointed at other codes has not been proved against them.
 */
function RuleEditor({
  rule,
  copy,
  entries,
  onClose,
}: {
  rule?: Rule;
  /** The rule being copied, and what to call the copy (`copyName`). */
  copy?: { from: Rule; name: string };
  entries: ComponentPath[];
  /** Closing, with the rule that was saved where one was: the library opens
   *  on it, which is where everything there is to do to it now is - for an
   *  administrator, approving the rule they have just written and tried. */
  onClose: (saved?: Rule) => void;
}) {
  const toast = useToast();
  const create = useCreateRule();
  const update = useUpdateRule();
  // The rule's own test, run on the way out of here: see `submit`.
  const test = useTestRule();
  const run = useRun();
  // What the fields start as: the rule being edited, or the one being copied.
  const seed = rule ?? copy?.from;
  const [name, setName] = useState(rule?.name ?? copy?.name ?? '');
  const [description, setDescription] = useState(seed?.description ?? '');
  const [reach, setReach] = useState<Reach>(() =>
    seed
      ? reachOf(seed)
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
  const [sql, setSql] = useState(seed?.sql ?? '');
  // The values the SQL compares against, named rather than typed into it:
  // one customer's word for a hire is not the next one's, and the rule's
  // logic should not have to be copied to say so (`BindVariables`).
  const [binds, setBinds] = useState<RuleBind[]>(seed?.binds ?? []);
  // And what to use for them for one test, which is not a change to the rule.
  const [trialBinds, setTrialBinds] = useState<BindValueMap>({});
  // The dialog they are declared in. `fresh` is how the SQL box's `{` menu
  // opens it: somebody reached for a name that does not exist yet, so it
  // opens with an empty row rather than with a button to make one.
  const [bindsOpen, setBindsOpen] = useState<{ fresh: boolean } | null>(null);
  // The ones that are a variable: named, and named something the query can
  // carry. A half-typed row is not one yet, and a row named `Hire Code` is
  // one the server would refuse - neither belongs in the box as a chip, or
  // in the toolbar as something to insert.
  const named = binds.filter((bind, i) => bind.name.trim() && !nameProblem(binds, i));
  // Braces the query writes that stand for nothing. Said under the box,
  // where the query is, rather than only in the dialog: this is the one
  // thing about the variables an author is looking at the SQL to see.
  const missing = undeclared(sql, named);
  // And a variable the server will refuse whatever is done with it: a name
  // with a space in it, a duplicate, the wildcard's own name. Said here as
  // well as in the dialog, because from here it is what stops the buttons -
  // a test that cannot run is not a test that failed.
  const badBind = bindsProblem(binds);
  // One choice, not two. An error leaves the record out of the load and a
  // warning loads it, so what happens to the record is not a second question
  // - it was two dropdowns that could contradict each other.
  const [severity, setSeverity] = useState<RuleSeverity>(seed?.severity ?? 'error');
  const includeInDat = severity !== 'error';
  const [reason, setReason] = useState(seed?.reason ?? '');
  // Trying the SQL in the box against a workspace's rows, before it is a rule
  // at all: the records it catches are what tells the author it is right.
  const [trialWorkspace, setTrialWorkspace] = useState<number | null>(null);
  const [trialComponent, setTrialComponent] = useState<number | null>(null);
  const [trial, setTrial] = useState<SqlTrial | null>(null);
  // And what that trial proved, about which query. A rule tried here against
  // a workspace's rows has been tested; keeping what it was tried on is what
  // lets saving write that down, instead of handing the author a draft that
  // has to be tested a second time from the library before anybody can
  // approve it.
  const [tried, setTried] = useState<Tried | null>(null);
  const [trying, setTrying] = useState(false);
  const [trialOpen, setTrialOpen] = useState(false);
  const busy = create.isPending || update.isPending;
  const sqlChanged = !!rule && sql.trim() !== rule.sql;
  /* Changing a saved query, confirmed hunk by hunk.
   *
   * `confirming` holds what the save would do, and `rejected` the hunks of
   * it the person has turned down - so what is written is the edit minus
   * those, and not whatever the box happens to hold. Null while nothing is
   * being confirmed, which is also how `submit` knows it has already asked. */
  const [confirming, setConfirming] = useState<DiffHunk[] | null>(null);
  const [rejected, setRejected] = useState<ReadonlySet<string>>(new Set());
  // The query as it was before Format laid it out, for as long as nobody
  // has typed since: the one edit in this dialog nobody made by hand.
  const [unformatted, setUnformatted] = useState<string | null>(null);
  const { reveal, stop: stopReveal } = useReveal(setSql);
  const moved = !!rule && !same(reach, reachOf(rule));
  // Whether there is anything here for a save to commit: a new rule, or SQL
  // or a reach that has moved. It is what the button is offered on, and what
  // the trial box goes by in saying its test will be kept.
  const commits = !rule || sqlChanged || moved;
  /* What the confirmation would save, and whether that is anything at all.
   * Rejecting every hunk puts the query back exactly as the rule has it, and
   * then there is nothing to commit - unless the reach has moved, which is
   * the other thing this button writes. */
  const keeping = rule && confirming ? withDecisions(rule.sql, sql.trim(), rejected) : sql;
  const nothingToSave = !!rule && !!confirming && keeping === rule.sql && !moved;
  const ai = useAiStatus();
  /* What the editor may offer besides a blank SQL box is an administrator's
     answer, kept with the models on the AI assistant page and read from the
     status with everything else about the assistant.
  
     Describing a new rule needs both: the switch thrown, and a model with a
     key behind it to do the writing. It is offered for one component only -
     the model is prompted with that component's own tables, so it writes SQL
     that names them, where a wider rule reads `staging` and is written by
     hand - and never for a copy, which already has the query it was copied
     for.
  
     Copy prompt needs only the switch: the brief is the server's own, and
     the model that reads it is the author's. */
  const assistant = !!ai.data?.nlpEnabled && !!ai.data?.configured;
  const copyPromptOffered = !!ai.data?.promptEnabled;
  const canDescribe = assistant && !rule && !copy && reach.scope === 'component';
  const [mode, setMode] = useState<'describe' | 'sql'>('describe');
  const describing = canDescribe && mode === 'describe';
  const [draft, setDraft] = useState<NlpDraft | null>(null);
  const [writing, setWriting] = useState(false);
  // How many times the model may be asked again with its own errors.
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const waited = useElapsed(startedAt, writing);
  const [verdict, setVerdict] = useState<SqlVerdict | null>(null);
  // The query as it stands now, for an answer that comes back after it moved.
  const latest = useRef(sql);
  const [showTables, setShowTables] = useState(false);
  // Which workspace names the flexfield slots in Show tables: `flex1`
  // says nothing until a workspace says what it put there.
  const [slotsFrom, setSlotsFrom] = useState<number | null>(null);
  const [formatting, setFormatting] = useState(false);
  const sqlBox = useRef<SqlEditorHandle | null>(null);
  const reasonBox = useRef<ReasonBoxHandle | null>(null);
  // Always fetched, not only when the tables are shown: the reason offers the
  // attribute names to insert, and refuses any other.
  const schema = useRuleSchema(reach, slotsFrom);

  function write() {
    setWriting(true);
    setStartedAt(new Date().toISOString());
    quietly(
      run(
        () => writeRule(componentId, description),
        // Nothing is said when the model did not get there: what it tried is
        // in the box with the verdict under it, which is more than a line
        // can carry. The island simply stops.
        (d) => (d.ok ? `Drafted a rule, checked over ${plural(d.testRows, 'test row')}` : ''),
        // A model writing SQL, running it and reading the error it got is
        // several round trips of its own, and this is the one box in the
        // console where a minute of waiting is normal.
        {
          key: `ai-rule:${componentId}`,
          title: 'Writing a rule',
          detail: 'Drafting it, running it, reading what came back',
        },
      )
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
  // The same table as a rule has to write it: a component's own is
  // `"PersonName"`, and PostgreSQL would fold it unquoted.
  const tableSql = schema.data?.stagingTableSql ?? '';
  // The rows being validated, column by column: what each name the reason
  // offers holds, which is what it is chosen by.
  const staging = stagingOf(schema.data?.tables ?? [], table);
  // And which of them the query returns, which is the only list a reason can
  // honestly be offered: a rule selects three columns out of ninety, and the
  // run has in hand what it selected. Kept current as the SQL is typed, by
  // the verify above.
  const returned = verdict?.outputs ?? [];
  // The same names the box offers while they are typed, as chips to put one
  // in without typing at all. One list, so the two cannot disagree about
  // what this rule can name.
  const tokens = offersFor(returned, staging?.columns ?? [], table, '');

  /** The wildcard as a chip, where the caret is. The box owns the caret, so
   *  it is the box that puts it in; here is only the button that asks. */
  function insertWildcard() {
    sqlBox.current?.insertWildcard();
    setVerdict(null);
  }

  /* The brief for whatever assistant the author already uses.
   *
   * Not everyone writes rules in this box with the console's own assistant
   * turned on; plenty have a ChatGPT, Gemini or Claude window open beside
   * it. What that window is missing is the only thing it cannot guess - the
   * tables, and the exact spelling of every name in them - and typing a
   * column from memory is how a rule comes back naming `personnumber`.
   *
   * So it is handed over in one click, written by the server from the same
   * schema the built-in assistant is given (`briefFor`). Copied rather than
   * shown: it is pages of DDL, and the place it gets read is the other
   * window.
   *
   * The button is offered only where an administrator has turned it on
   * (the AI assistant page); with it off, Show tables has the same names,
   * spelt the same way, for anybody who wants to read them here instead.
   */
  async function copyPrompt() {
    const brief = briefFor(schema.data?.prompt ?? '', binds);
    if (!brief) return;
    try {
      await navigator.clipboard.writeText(brief);
      toast('Prompt copied — paste it into ChatGPT, Claude or Gemini and paste the SQL back here');
    } catch {
      // No clipboard (an insecure origin, or a browser that refuses): say so
      // rather than leaving the button looking as though it worked.
      toast('This browser would not let the page copy it — Show tables has the same names', 'error');
    }
  }

  /** The query laid out, by the same parser that checks it. Nothing is
   *  guessed at: SQL it cannot read comes back as the error it is, and the
   *  box is left exactly as it was. */
  /* Returned rather than swallowed: the button is the one reading how this
   * went, and a rejection is how it knows to say so. `useRun` has already
   * put the message on screen, so nothing is lost by letting it through. */
  function format(): Promise<void> {
    if (!sql.trim()) return Promise.resolve();
    const was = sql;
    setFormatting(true);
    return run(() => formatSql(sql, binds))
      .then((laid) => {
        setVerdict(null);
        // Written in rather than dropped in, and kept so Undo has
        // something to put back (`lib/useReveal.ts`).
        setUnformatted(was);
        reveal(laid.sql);
      })
      .finally(() => setFormatting(false));
  }

  /** The query as it was before the parser had it. Offered only while it is
   *  still the same query that came back: once somebody types, what they
   *  typed is theirs and there is nothing here to undo. */
  function undoFormat() {
    if (unformatted === null) return;
    stopReveal();
    setSql(unformatted);
    setUnformatted(null);
    setVerdict(null);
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
  const settings = { name: name.trim(), description, severity, includeInDat, reason, binds };
  const auto = useAutosave({
    initial: rule
      ? {
          name: rule.name,
          description: rule.description,
          severity: rule.severity,
          includeInDat: rule.includeInDat,
          reason: rule.reason,
          binds: rule.binds,
        }
      : settings,
    can: (values) => (values.name ? bindsProblem(values.binds) : 'a rule needs a name'),
    save: (values) => update.mutateAsync({ id: rule?.id ?? 0, ...values }),
  });
  // A new rule has nothing to save into yet; it is created by the button.
  const autosaves = !!rule && rule.scope !== 'common';
  const keep = (next: Partial<typeof settings> = {}) => {
    if (autosaves) auto.flush({ ...settings, ...next });
  };

  function check() {
    const asked = sql;
    verifySql(reach, sql, binds)
      .then((read) => {
        // Not over a newer query: the answer describes the text it was sent,
        // and an older one landing last would offer the reason columns the
        // query no longer returns.
        if (asked === latest.current) setVerdict(read);
      })
      .catch((err: unknown) => {
        if (asked !== latest.current) return;
        setVerdict({ ok: false, errors: [errorText(err)], warnings: [], tables: [], reach: 0, fits: [], outputs: [] });
      });
  }

  /* What the query returns, read while it is being written.
   *
   * It is what the reason below may fill in - the run has in hand what the
   * SELECT returned for the flagged record and nothing else - so the box
   * offering those names has to know them before anybody presses anything.
   * `/verify` exists for this: it parses, says what comes back, and saves
   * nothing. Held back until the typing stops, and never sent for a query
   * with a half-written variable in it, which would only come back as a
   * parse error nobody asked for.
   */
  useEffect(() => {
    latest.current = sql;
    if (!sql.trim() || badBind || missing.length > 0) return;
    const timer = setTimeout(check, 600);
    return () => clearTimeout(timer);
    // `check` is read, not depended on: it closes over exactly these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sql, reach, binds, badBind, missing.length]);

  function tryRows() {
    if (trialWorkspace === null) return;
    setTrying(true);
    trialSql(reach, sql, trialWorkspace, trialComponent, binds, trialBinds)
      .then((result) => {
        setTrial(result);
        // The query as it was tried, not as the box may read by the time it
        // is saved: editing it afterwards makes the trial about something
        // else, which is what `proven` notices.
        setTried(
          result.ok
            ? {
                sql,
                reach,
                workspaceId: trialWorkspace,
                componentId: trialComponent,
                workspaceName: result.workspaceName,
              }
            : null,
        );
      })
      .catch((err: unknown) => {
        setTried(null);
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
        });
      })
      .finally(() => setTrying(false));
  }

  /** Closing is not cancelling for a rule that already exists: what was
   *  typed and not yet left is written on the way out. */
  function close() {
    keep();
    onClose();
  }

  /* Saving a change to a rule that already exists asks first.
   *
   * Not because a save is dangerous - it is not, the rule keeps its history
   * - but because this one has a consequence somewhere else: an approved
   * rule goes back to draft, and whoever approved it has to read the query
   * again. "The SQL has changed" is what the box already says; what the
   * dialog adds is the lines, and the chance to keep one edit and drop
   * another without going back to find them.
   *
   * A new rule, and a rule whose query has not moved, go straight through:
   * there is nothing to show and nobody to send back to draft. */
  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (rule && sqlChanged && confirming === null) {
      setRejected(new Set());
      setConfirming(diffHunks(rule.sql, sql.trim()));
      return;
    }
    save(rule ? withDecisions(rule.sql, sql.trim(), rejected) : sql);
  }

  /** Write it, with the query the confirmation settled on. */
  function save(keeping: string) {
    const next = keeping.trim();
    // What the box holds is what was saved: a hunk left out here is left out
    // of the editor too, or the next save would offer it again.
    if (next !== sql.trim()) setSql(next);
    setConfirming(null);
    // A trial that is still about the query being saved. Read here, before
    // the save: editing the SQL or moving the rule would make it a trial of
    // something else, and saving does not change what passed.
    const tested = tried && tried.sql.trim() === next && same(tried.reach, reach) ? tried : null;
    quietly(
      run(
        async () => {
          const saved = await (rule
            ? update.mutateAsync({
                id: rule.id,
                name,
                description,
                severity,
                includeInDat,
                reason,
                binds,
                ...(next === rule.sql ? {} : { sql: next }),
                // Only when it has actually moved: sending a reach that is
                // the one it already has would send it back to draft for
                // nothing.
                ...(moved ? reach : {}),
              })
            : create.mutateAsync({
                name,
                description,
                ...reach,
                sql: next,
                binds,
                severity,
                includeInDat,
                reason,
                // Who wrote the query, which a copy inherits: the SQL in
                // the box is the one Claude wrote for the original unless
                // somebody has since changed it here.
                generatedBy:
                  (draft && next === draft.sql.trim()) ||
                  (copy?.from.generatedBy === 'claude' && next === copy.from.sql.trim())
                    ? 'claude'
                    : 'manual',
              }));
          // A rule tried here against a workspace's rows has been tested, and
          // the library should not ask for that same test again before
          // anybody can approve it. It is run against the saved rule rather
          // than taken on the trial's word: what is written down is then a
          // test of what was saved, with the rule's own configured values -
          // and a query that will not run against them leaves the rule the
          // draft it is.
          const check = tested
            ? await test
                .mutateAsync({
                  id: saved.id,
                  workspaceId: tested.workspaceId,
                  ...(tested.componentId === null ? {} : { componentId: tested.componentId }),
                })
                .catch(() => null)
            : null;
          return { saved, check };
        },
        ({ check }) => {
          const what = rule ? `Saved "${name.trim()}"` : `Added "${name.trim()}"`;
          const where = tested?.workspaceName || 'those rows';
          if (!check) return rule ? what : `${what} as a draft`;
          return check.ok
            ? `${what} — tested against ${where}, awaiting approval`
            : `${what} as a draft — it did not pass against ${where}`;
        },
      ).then(({ saved }) => onClose(saved)),
    );
  }

  return (
    <>
      <Modal
        open
        size="large"
        onOpenChange={(open) => !open && close()}
        title={rule ? `Edit ${rule.name}` : copy ? `Copy of ${copy.from.name}` : 'New rule'}
        // Where an edited rule says it is saved. A new one has nowhere to
        // save to yet, so it says nothing and keeps its button.
        footLeft={autosaves ? <SaveLine state={auto.state} idle="Saves as you leave each field" /> : undefined}
        foot={
          <>
            <Button onClick={close}>{rule ? 'Close' : 'Cancel'}</Button>
            {/* The one thing left for a button: SQL and reach are what send a
                rule back to draft, so they are committed on purpose. */}
            {commits && (
              <Button
                variant="primary"
                onClick={() => submit()}
                disabled={busy || !name.trim() || !sql.trim()}
                blockedReason={badBind || undefined}
              >
                {rule ? 'Save the SQL' : copy ? 'Add the copy' : 'Add rule'}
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
            {/* What a copy is, said once where the name it was given is:
                everything of the original came with it, nothing of the
                original changes, and it starts over at draft. */}
            {copy && (
              <span className="field-hint">
                A copy of <b>{copy.from.name}</b> — its SQL, its values and what a finding means came with it. It is a
                draft of its own, tested and approved on its own; the rule it came from is untouched.
              </span>
            )}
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
                    The SQL reads <span className="mono">{tableSql || 'that component\u2019s own table'}</span>.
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
                  The same query over other rows, so the rule goes back to draft.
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
                    <div className="ref-batch-note">A round trip and a sandbox run per attempt — a minute or two.</div>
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
                  {/* Pressing a chip leaves the caret where it was in the box
                      (no mousedown, no focus taken), so the chip goes in at
                      the caret and not wherever the click put it. */}
                  <button
                    type="button"
                    className="tag tag-btn mono"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={insertWildcard}
                    title={`Put ${WILDCARD} in as a chip — the table holding the rows being validated`}
                  >
                    {WILDCARD}
                  </button>
                  {/* And each value this rule compares against, by name: a
                      bind variable belongs in the query the same way the
                      wildcard does, so it goes in the same way. */}
                  {binds
                    .filter((bind) => bind.name.trim())
                    .map((bind) => (
                      <button
                        key={bind.name}
                        type="button"
                        className="tag tag-btn mono"
                        title={bind.description || `Put ${braced(bind.name)} in — a value this rule compares against`}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => {
                          sqlBox.current?.insert(braced(bind.name));
                          setVerdict(null);
                        }}
                      >
                        {braced(bind.name)}
                      </button>
                    ))}
                  {/* Format is the one button here that changes the whole
                      box, so it is the one that says it is working: smoui's
                      `StatefulButton` carries the click through its spinner
                      to its tick, and the query itself arrives written in
                      rather than swapped out (`lib/useReveal.ts`).
                      It has no disabled state of its own, so a query that
                      cannot be laid out because there isn't one is the
                      app's own button, blocked and saying why. */}
                  {sql.trim() ? (
                    <StatefulButton
                      className="btn btn-sm"
                      style={{ borderRadius: 'var(--radius-sm)' }}
                      onClick={format}
                      loadingLabel="Formatting"
                      successLabel="Formatted"
                      errorLabel="Not laid out"
                    >
                      Format
                    </StatefulButton>
                  ) : (
                    <Button size="sm" disabled blockedReason="There is no query to lay out yet">
                      Format
                    </Button>
                  )}
                  {unformatted !== null && !formatting && (
                    <Button size="sm" className="fmt-undo" onClick={undoFormat}>
                      Undo
                    </Button>
                  )}
                  <Button size="sm" aria-haspopup="dialog" onClick={() => setShowTables(true)}>
                    Show tables
                  </Button>
                  {copyPromptOffered && (
                    <Button
                      size="sm"
                      onClick={copyPrompt}
                      disabled={!schema.data?.prompt}
                      title="Copy a brief of these tables, to paste into your own assistant"
                    >
                      Copy prompt
                    </Button>
                  )}
                  {/* Where the values this rule compares against are
                      declared. A dialog of its own, like Show tables: four
                      rows unrolling in the middle of the form push the rest
                      of the rule off the screen. */}
                  <Button
                    size="sm"
                    aria-haspopup="dialog"
                    variant={badBind ? 'danger' : 'default'}
                    onClick={() => setBindsOpen({ fresh: false })}
                  >
                    Bind variables{named.length > 0 && ` (${named.length})`}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => {
                      check(); // the static read, for the reason's column tokens
                      setTrialOpen(true);
                    }}
                    disabled={!sql.trim()}
                    blockedReason={badBind || undefined}
                  >
                    Test SQL
                  </Button>
                </div>
              </div>
              <SqlEditor
                id="r_sql"
                value={sql}
                handle={sqlBox}
                busy={formatting}
                // So a declared name is a chip here, like the wildcard, and
                // typing `{` offers them rather than putting a bare brace in.
                binds={named}
                // And so the columns this rule may name are offered as they
                // are typed, written as SQL has to write them: a column is
                // `"PersonNumber"`, and typing that from memory is how a
                // rule comes back from the save as `personnumber`.
                tables={schema.data?.tables}
                onNewBind={() => setBindsOpen({ fresh: true })}
                onChange={(next) => {
                  // Typed, so the rest of what was arriving is no longer
                  // wanted and there is nothing left to undo.
                  stopReveal();
                  setUnformatted(null);
                  setSql(next);
                  setVerdict(null);
                }}
                placeholder={'SELECT line_number, "PersonNumber"\nFROM "PersonName"\nWHERE "PersonNumber" IS NULL'}
              />
              {/* What the box holds, said plainly: a query is a thing with a
                  length, and the dialect it is read as is not a guess. */}
              <div className="sql-editor-foot">
                {/* While the parser has it, the count is not the news. */}
                {formatting ? (
                  <ShimmerText className="smoui-shimmer" text="Laying the query out" />
                ) : (
                  <span>{plural(sql ? sql.split('\n').length : 0, 'line')}</span>
                )}
                <span>PostgreSQL</span>
              </div>
            </div>
            <span className="field-hint">
              The <span className="mono">{WILDCARD}</span> chip stands for{' '}
              <span className="mono">{tableSql || 'staging'}</span>, the table of whichever component the rule runs
              against. <span className="mono">Ctrl</span>+<span className="mono">Space</span> offers the columns.
              {reach.scope !== 'component' &&
                assistant &&
                ' Claude writes SQL for one component, so this one is yours.'}
            </span>
            {missing.length > 0 && (
              <span className="field-hint is-warn">
                The SQL names {missing.map(braced).join(', ')}, which {missing.length === 1 ? 'is' : 'are'} not a bind
                variable of this rule.{' '}
                {/* The names arrive in the dialog already written, spelt as
                    the query spells them (`declaring`): what is left is what
                    each is for and what it is set to. */}
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    setBinds(declaring(binds, missing));
                    setBindsOpen({ fresh: false });
                  }}
                >
                  Declare {missing.length === 1 ? 'it' : 'them'}
                </button>
                , or correct the spelling in the query.
              </span>
            )}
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
                Saved when these were two choices, so it still loads what it flags and blocks validation. Saving now
                leaves those records out instead.
              </span>
            )}
          </div>
          <div className="form-field full">
            <label htmlFor="r_reason">Reason for failure</label>
            <ReasonBox
              id="r_reason"
              handle={reasonBox}
              value={reason}
              onChange={setReason}
              onCommit={() => keep()}
              // The query's own columns, as the server reads them off it
              // while it is typed. Empty where it cannot say what it returns
              // - a `SELECT *`, or a column built in a subquery - and there
              // the component's own are offered, because there the library
              // has no opinion either.
              returned={returned}
              columns={staging?.columns ?? []}
              table={table}
              placeholder="{PersonName.PersonNumber} has no last name, so the record cannot be loaded."
            />
            <span className="field-hint">
              Optional, and shown against each flagged record. Typing <span className="mono">{'{'}</span> offers the
              columns the SQL returns, filled in per record.
            </span>
            {tokens.length > 0 ? (
              // Chips rather than buttons: they put a token into the sentence
              // above, which is what the wildcard chip over the SQL does too.
              <div className="token-row" role="group" aria-label="Columns to put in the reason">
                <span className="field-hint">Insert</span>
                {tokens.map((offer) => (
                  <button
                    key={offer.token}
                    type="button"
                    className="tag tag-btn mono"
                    title={offer.said}
                    // Where the caret is in the sentence, or over what is
                    // selected - not on the end of it - and the way a
                    // keystroke goes in, so Ctrl+Z takes it back.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      const next = reasonBox.current?.insert(offer.token);
                      if (next !== undefined) keep({ reason: next });
                    }}
                  >
                    {offer.token}
                  </button>
                ))}
              </div>
            ) : (
              <span className="field-hint">
                {reach.scope === 'component'
                  ? 'Write the SQL above and the columns it returns are offered here.'
                  : 'This rule runs against whichever component is being validated, so what it can name is whatever its own SELECT returns \u2014 write it above and they are offered here.'}
              </span>
            )}
          </div>
          <button type="submit" hidden />
        </form>
      </Modal>
      {/* Changing a query that is already saved, shown as what it changes.
          `FileDiffCard` holds the verdicts; the SQL written is rebuilt from
          them (`lib/sqlDiff.ts`), so rejecting a hunk here leaves that part
          of the rule exactly as it stands. */}
      {confirming && rule && (
        <Modal
          open
          size="large"
          onOpenChange={(open) => !open && setConfirming(null)}
          title={`Change the SQL of ${rule.name}?`}
          foot={
            <>
              <Button onClick={() => setConfirming(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() => save(keeping)}
                disabled={busy}
                blockedReason={
                  nothingToSave ? 'Every change is rejected, so the query would be the one already saved' : undefined
                }
              >
                {rule.status === 'approved' ? 'Save, and send it back to draft' : 'Save the SQL'}
              </Button>
            </>
          }
        >
          <p className="confirm-message">
            {rule.status === 'approved'
              ? `${rule.name} is approved. Saving a different query sends it back to draft, and an administrator has to read it and approve it again.`
              : `What this save changes in the query ${rule.name} already has.`}{' '}
            Reject a change to leave that part of the rule as it is; what is left is what gets saved.
          </p>
          {confirming.length === 0 ? (
            <p className="diff-none">The query is the one already saved.</p>
          ) : (
            <FileDiffCard
              className="smoui-diff"
              path={`${rule.name}.sql`}
              hunks={confirming}
              onDecide={(id, decision) =>
                setRejected((was) => {
                  const next = new Set(was);
                  if (decision === 'rejected') next.add(id);
                  else next.delete(id);
                  return next;
                })
              }
            />
          )}
        </Modal>
      )}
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
          records={commits}
          onClose={() => setTrialOpen(false)}
          binds={binds}
          values={trialBinds}
          setValues={setTrialBinds}
        />
      )}
      {bindsOpen && (
        <BindVariablesDialog
          binds={binds}
          sql={sql}
          startBlank={bindsOpen.fresh}
          onChange={(next) => {
            setBinds(next);
            setVerdict(null);
          }}
          onCommit={(next) => {
            setBinds(next);
            setVerdict(null);
            keep({ binds: next });
          }}
          onInsert={(text) => {
            setBindsOpen(null); // the caret is in the box, not in here
            sqlBox.current?.insert(text);
            setVerdict(null);
          }}
          onClose={() => {
            // A row nobody named is a row nobody started: it goes rather
            // than being saved as a variable with no name.
            const kept = binds.filter((bind) => bind.name.trim() || bind.description || bind.value);
            setBinds(kept);
            keep({ binds: kept });
            setBindsOpen(null);
          }}
        />
      )}
      {showTables && (
        <SchemaTablesBox
          reach={reach}
          entries={entries}
          tables={schema.data?.componentTables}
          // The pod's reference tables: what a lookup rule joins against.
          // They were missing here, so the one table that answers for every
          // lookup report the pod has loaded could be named in the SQL and
          // offered by the autocomplete, but never read.
          references={schema.data?.tables?.filter((t) => t.reference)}
          podName={schema.data?.podName ?? ''}
          more={schema.data?.moreTables ?? 0}
          stagingTable={table}
          workspaceId={slotsFrom}
          setWorkspaceId={setSlotsFrom}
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
  references,
  podName,
  more,
  stagingTable,
  workspaceId,
  setWorkspaceId,
  error,
  onClose,
}: {
  reach: Reach;
  entries: ComponentPath[];
  tables?: SchemaTable[];
  references?: SchemaTable[];
  podName: string;
  more: number;
  stagingTable: string;
  workspaceId: number | null;
  setWorkspaceId: (id: number | null) => void;
  error: string;
  onClose: () => void;
}) {
  const where = reachLabel(reach, entries);
  const workspaces = useWorkspaces();
  const wide = reach.scope !== 'component';
  /* A table per component the rule reaches, each under its own name. A wider
   * rule writes `staging` for whichever of them it meets, so one merged list
   * of columns was all this showed - which is not what somebody asking which
   * tables are here wants to read. The pod's own tables are not here at all:
   * a rule is written about the customer's records, and what the pod holds
   * is read where the pod is. */
  const pathOf = (id: number | null) => {
    const entry = entries.find((e) => e.component.id === id);
    return entry ? `${entry.module.name} › ${entry.businessObject.name} › ${entry.component.name}` : '';
  };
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
        The tables a rule here reads, one per component it runs against.
        {wide && (
          <>
            {' '}
            The SQL names <span className="mono">{stagingTable}</span> — the component being validated — and these are
            the tables it will be.
          </>
        )}
      </p>
      {/* A workspace answers two questions at once: which attribute is in
          each of the fifteen reserved slots, which only it knows, and which
          pod the reference data comes from - so whether a lookup rule
          written here would have anything to read. */}
      <div className="form-field schema-slots">
        <label htmlFor="schemaWorkspace">Workspace</label>
        <select
          id="schemaWorkspace"
          value={workspaceId ?? ''}
          onChange={(e) => setWorkspaceId(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">No workspace — the slots as they are reserved, and no pod</option>
          {(workspaces.data ?? []).map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
        <span className="field-hint">
          It names the flexfield slots and the pod whose lookup values a rule is checked against.
          {podName && (
            <>
              {' '}
              Reference data below is <strong>{podName}</strong>&apos;s.
            </>
          )}
        </span>
      </div>
      {tables ? (
        <>
          <SchemaTables tables={tables} stagingTable={stagingTable} pathOf={pathOf} />
          {more > 0 && (
            <p className="field-hint">
              And {plural(more, 'table')} more. Narrow the rule to a module or a business object to read them.
            </p>
          )}
          {references && references.length > 0 && (
            <>
              <h3 className="schema-heading">What the pod holds</h3>
              <p className="field-hint">
                The instance&apos;s own data, joined against the records being validated.{' '}
                <span className="mono">{LOOKUP_TABLE}</span> is every lookup report the pod has loaded, in one shape.
                {workspaceId === null && ' Choose a workspace above to see which of these its pod has loaded.'}
              </p>
              <SchemaTables tables={references} stagingTable={stagingTable} />
            </>
          )}
        </>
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

function SchemaTables({
  tables,
  stagingTable,
  pathOf,
}: {
  tables: SchemaTable[];
  stagingTable: string;
  pathOf?: (id: number | null) => string;
}) {
  return (
    <div className="rule-schema hint-gap">
      {tables.map((table) => (
        // The rows being validated are also what the wildcard names, so the
        // table says so where somebody is reading its columns to write SQL.
        <SchemaTableView
          key={table.name}
          table={table}
          wildcard={table.name === stagingTable}
          where={pathOf ? pathOf(table.componentId) : ''}
        />
      ))}
    </div>
  );
}

function SchemaTableView({ table, wildcard, where = '' }: { table: SchemaTable; wildcard: boolean; where?: string }) {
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
        {/* The spelling a rule has to use, quotes and all. */}
        <span className="mono">{table.sqlName || table.name}</span>
        {where && <span className="dim">{where}</span>}
        {table.reference && <Tag>reference</Tag>}
        {table.loaded === true && <Tag>{plural(table.rowCount, 'row')}</Tag>}
        {table.loaded === false && <Tag>not loaded</Tag>}
        {wildcard && <Tag mono>{WILDCARD}</Tag>}
      </h4>
      <p className="field-hint">
        {table.description}
        {wildcard && ` Writing ${WILDCARD} in the SQL reads this table, whichever component is being validated.`}
        {/* A run skips a rule reading an unloaded reference table outright,
            and skips it whole - so this is worth saying before the rule is
            written rather than after it has been saved and run. */}
        {table.loaded === false && (
          <>
            {' '}
            This pod holds nothing for it, so a rule that reads it is skipped whole.
            {table.report ? (
              <>
                {' '}
                Load <strong>{table.report}</strong> against the pod.
              </>
            ) : table.name === LOOKUP_TABLE ? (
              // No single report fills this one: a run builds it from every
              // lookup report the pod has, so any of them fills it.
              ' Load a lookup report against the pod.'
            ) : (
              // A built-in table nobody has pointed a report at. Saying
              // "load it" would be advice nobody can take.
              ' No report in the library fills it yet.'
            )}
          </>
        )}
        {table.loaded === true && table.loadedAt && (
          <>
            {' '}
            Loaded {relTime(table.loadedAt)}
            {table.report ? ` from ${table.report}.` : '.'}
          </>
        )}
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
                      {column.sqlName || column.name}
                      {/* What this workspace put in the slot, where one has
                          said: `flex1` is a reserved column and nothing more
                          until then. */}
                      {column.kind === 'flex' && column.attribute && <span className="dim"> ({column.attribute})</span>}
                      {column.key && <Tag>user key</Tag>}
                      {column.required && !column.key && <Tag>required</Tag>}
                    </td>
                    <td className="mono dim">{column.type}</td>
                    {/* A template column is named after its attribute, so there
                        is nothing left for this cell to say and a dash would
                        read as something missing. */}
                    {says && (
                      <td>
                        {/* A template column is named after its attribute and
                            a filled slot says so beside its name, so neither
                            has anything left for this cell. */}
                        {column.kind === 'flex' && column.attribute
                          ? ''
                          : holds(column) || (column.kind === 'template' ? '' : <span className="dim">–</span>)}
                      </td>
                    )}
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
  // The attribute, unless the column is already named after it - which it is
  // for everything but a flexfield slot, so saying it twice says nothing.
  const attribute = column.attribute === column.name ? '' : column.attribute;
  return [attribute, ...said].filter(Boolean).join(' — ');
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
  records,
  onClose,
  binds,
  values,
  setValues,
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
  /** Whether saving will keep what passes here as the rule's own test. It
   *  will for a new rule, and for one whose SQL or reach has moved - those
   *  are what the save button commits. An edit that only changes policy
   *  saves itself as it goes and leaves the standing test alone. */
  records: boolean;
  onClose: () => void;
  /** The variables the editor declared, with the values they are configured
   *  with. */
  binds: RuleBind[];
  /** And what to use for them just here: the same logic tried against
   *  another customer's words. Nothing is saved. */
  values: BindValueMap;
  setValues: (values: BindValueMap) => void;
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
      <p className="pick-intro">The workspace whose rows to run this against.</p>
      <BindValues
        binds={binds.filter((bind) => bind.name.trim())}
        values={values}
        onChange={setValues}
        label="this test"
        hint="Just for this run of the query — the rule keeps the values it was configured with."
      />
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
      {trial?.ok && records && (
        <p className="pick-intro">
          This counts as the rule&apos;s test: saving now runs it once more against <b>{trial.workspaceName}</b>, with
          the rule&apos;s own values, and writes it down — so the rule is awaiting approval rather than a draft nobody
          has tried.
        </p>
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
  // What to compare against for this one test: the rule's own values unless
  // somebody says otherwise here, and nothing is saved either way.
  const [values, setValues] = useState<BindValueMap>({});
  // Approving is a confirmation, not a test: what the rule passed and when is
  // named at the top, the query is at the bottom, and the answer is one
  // button. Running it against a workspace's rows is still offered - an
  // approver who wants to watch it should not have to leave - but it is
  // asked for rather than stood in the way.
  const [again, setAgain] = useState(mode === 'test');

  const tryIt = () =>
    quietly(
      run(
        () =>
          test.mutateAsync({
            id: rule.id,
            ...(workspaceId === null ? {} : { workspaceId }),
            ...(componentId === null ? {} : { componentId }),
            binds: values,
          }),
        // What it found, where it found it against real rows. SQL that does
        // not fit is the dialog's to show: it is a reading of the query, not
        // an answer about records.
        (r) =>
          r.ok && r.records ? `${rule.name}: ${plural(r.flagged, 'finding')} in ${plural(r.records, 'record')}` : '',
        // Against a workspace this runs the query over every staged record,
        // transforming the component first where nothing was staged yet.
        { key: `rule-test:${rule.id}`, title: `Testing ${rule.name}`, detail: 'Running the query over the records' },
      ).then(setResult),
    );

  /* Approving.
   *
   * A draft has never passed anything, and nothing is approved untested - so
   * the test it needs is run here rather than asked for. That test reads no
   * rows: it is the query against the schema the rule is written for, which
   * is the one check a rule can pass with no data behind it, and it takes
   * about as long as the approval itself. An administrator who has read the
   * rule should not have to stop, pick a workspace and run it before they
   * can say yes.
   *
   * What it will not do is let SQL through that does not fit. Then the rule
   * is still a draft, nothing is approved, and what the test said is what
   * the toast says. */
  const approveIt = () =>
    quietly(
      run(
        async () => {
          if (rule.status === 'draft') {
            // Its own configured values, whatever is being tried above: what
            // is approved is the rule, not somebody else's words for it.
            const first = await test.mutateAsync({ id: rule.id, binds: {} });
            setResult(first);
            if (!first.ok) throw new Error(first.errors[0] ?? `${rule.name} does not pass.`);
          }
          return approve.mutateAsync({ id: rule.id });
        },
        (r) => `"${r.name}" approved — workspaces can use it now`,
      ).then(onClose),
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
            <Button variant="primary" disabled={test.isPending || approve.isPending} onClick={approveIt}>
              {test.isPending || approve.isPending ? 'Approving…' : 'Approve'}
            </Button>
          )}
        </>
      }
    >
      <p className="pick-intro">
        {mode === 'approve' && 'Approving this rule. '}
        {/* A draft being approved has no test to name, and "Last never
            tested" is not a sentence. What it says instead is what approving
            it will actually do. */}
        {mode === 'approve' && !rule.testedAt ? (
          <>Never run against a workspace&apos;s rows, so approving it checks the query against its schema alone.</>
        ) : (
          <>
            Last <LastTested rule={rule} />.
          </>
        )}
      </p>
      {rule.scope === 'common' ? (
        <p className="pick-intro">
          Built in: its SQL is generated for each component when it runs, from that component&apos;s own shape, so there
          is nothing here to try against a workspace.
        </p>
      ) : (
        <>
          {again ? (
            <>
              <BindValues
                binds={rule.binds}
                values={values}
                onChange={setValues}
                label="this test"
                hint={
                  mode === 'approve'
                    ? 'Approval is of the logic. Try other words here — nothing is saved.'
                    : 'Just for this test — the rule keeps the values it was configured with.'
                }
              />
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
            </>
          ) : (
            <p className="pick-intro">
              Approve it as it stands, or{' '}
              <button type="button" className="link-btn" onClick={() => setAgain(true)}>
                try it against a workspace&apos;s rows
              </button>{' '}
              first. Nothing changes until you approve it.
            </p>
          )}
        </>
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

/** The way back to the library, in the line under the rule's name where the
 *  library's own intro sits. The rule used to carry this inside its panel,
 *  because the panel was half a page with a list beside it; the rule is the
 *  page now, so the way out of it belongs to the page's header. */
function RuleCrumb({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" className="rule-back" onClick={onBack}>
      ‹ All rules
    </button>
  );
}

type Dialog =
  /* `how` is the question the header's one action asks: a rule is either
   * written here or read in from a file, and both answers lead to one of
   * the two below. */
  | { kind: 'how' | 'new' | 'import' }
  /** A copy of `rule`, under a name the library does not already have. */
  | { kind: 'clone'; rule: Rule; name: string }
  | { kind: 'edit' | 'sendBack' | 'delete'; rule: Rule }
  | { kind: 'trial'; rule: Rule; mode: 'test' | 'approve' }
  /** The ticked rules, already narrowed to the ones this account can do
   *  this to (`RuleList`), so the dialog can name them and mean it. */
  | { kind: 'approveMany' | 'deleteMany'; rules: Rule[] }
  /** Rules on their way out, and the question of which file: one rule from
   *  its menu, the ticked ones from the bar, or the library from the
   *  header, which is the one the spreadsheet asks for by id-less URL. */
  | { kind: 'export'; rules: Rule[]; whole?: boolean };

export function RulesPage() {
  const me = useSignedIn();
  const toast = useToast();
  const rules = useRules();
  const catalog = useCatalog();
  const remove = useDeleteRule();
  const approveMany = useApproveRules();
  const removeMany = useDeleteRules();
  const run = useRun();
  /* The question, and the question that was asked.
   *
   * Two states and not one, because the library is a form now. `filters` is
   * what is in the pickers; `asked` is what the table is answering. Filling
   * in "Module: Core HR" is half a question - the business object under it
   * is the other half - and a table that relaid itself between the two was
   * a table nobody had asked for yet. So the fields are filled in, Search
   * runs them, and the rows below are the answer to the last thing asked.
   *
   * `searched` is the difference between "asked for everything" and "has
   * not asked yet": both are `NO_FILTERS`, and only one of them has a
   * table under it. */
  const [filters, setFilters] = useState<RuleFilters>(NO_FILTERS);
  const [asked, setAsked] = useState<RuleFilters>(NO_FILTERS);
  const [searched, setSearched] = useState(false);
  /* Which page of the answer. Counted from 1, and back to 1 whenever the
   * question changes: page 7 of the last search is not a place in this
   * one. */
  const [page, setPage] = useState(1);
  /* What the table is sorted by. Newest first to begin with, which is what
   * "what has been going on here" looks like - and was a block of its own
   * ("Changed lately") on the overview screen this page no longer has. */
  const [order, setOrder] = useState<RuleOrder>(NEWEST_FIRST);
  /* Two different things, which the one-column library could blur and a
   * table cannot. `chosen` is the row the arrows are standing on, which is
   * reading; `opened` is the rule that has taken the page, which is work.
   * Walking a table of four hundred rules must not open four hundred rules. */
  const [chosen, setChosen] = useState<number | null>(null);
  const [opened, setOpened] = useState<number | null>(null);
  const [tab, setTab] = useState<RuleTab>('details');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  /* Which rules are ticked for export. Ids rather than rules, because the
   * library behind them is refetched: a tick has to survive the list
   * arriving again. Pruned where it is read rather than in an effect, so a
   * rule somebody deleted simply stops being picked. */
  const [picks, setPicks] = useState<ReadonlySet<number>>(() => new Set());
  /* The file's own text, shown to be copied by hand where the clipboard
   * refused it. Null the rest of the time: this is the second fallback of
   * two, and most browsers need neither. */
  const [fileText, setFileText] = useState<{ name: string; text: string } | null>(null);
  const close = () => setDialog(null);
  // Arrived from the console's search, which found a rule here: it is the
  // one in front of us until somebody chooses another, and it is dropped
  // from the URL the moment they do (`useFound`).
  const [found, clearFound] = useFound();
  // The list's search box, so the page's `/` can put the caret in it.
  const searchBox = useRef<HTMLInputElement | null>(null);

  if (!rules.data || !catalog.data) return <PageState error={rules.error ?? catalog.error} />;
  const entries = flattenCatalog(catalog.data);

  // The answer to the last question asked, in the order the table is sorted
  // by. Nothing at all until something has been asked: the page opens on the
  // question, not on four hundred rules.
  const shown = searched ? sortRules(filterRules(rules.data, entries, asked), entries, order) : [];
  // What the search was pointing at, where it is still in the list. Read
  // rather than remembered: the filters can take it away again, and a rule
  // that was filtered away is not the selection.
  const foundId = found ? (shown.find((r) => isFound(found, r.name))?.id ?? null) : null;
  // What the panel shows: the chosen rule while it is still in front of us,
  // and otherwise nothing - which is the library's own overview, not a blank
  // panel. So the page opens on what the library is rather than on whichever
  // rule sorted first, and deleting a rule or filtering it away lands back
  // there instead of on a stranger's draft.
  const selected = selectionFor(shown, chosen ?? foundId);
  // The rule that has the page. Looked up in the library rather than in
  // `shown`, because narrowing the table behind an open rule is not closing
  // it: somebody reading a rule and changing a lens means to come back to a
  // different table, not to be thrown out of the rule.
  const rule = opened === null ? null : (rules.data.find((r) => r.id === opened) ?? null);
  const waiting = rules.data.filter((r) => r.status === 'configured').length;
  // The ticks that still mean something, and the file they would make: in
  // the library's own order, which is the order the file carries them in.
  const picked = prunePicks(picks, rules.data);
  const forFile = pickedRules(picked, rules.data);

  /** Open a rule, which takes the page: it is also the row the arrows come
   *  back to when the library does. */
  const pick = (id: number) => {
    setChosen(id);
    setOpened(id);
    clearFound();
  };

  /** The editor closing. A rule that was saved is the one to open on: it is
   *  where what can be done to it now is said - tested, approved, sent back,
   *  cloned - and a new rule otherwise goes into a list of hundreds with
   *  nothing to say it arrived. */
  const written = (saved?: Rule) => {
    if (saved) pick(saved.id);
    close();
  };

  /** An import closing. The rules it created are drafts of this account's,
   *  and the first of them is where the library lands: a dozen new rules in
   *  a list of four hundred otherwise arrive silently. */
  const imported = (created?: Rule[]) => {
    const first = created?.[0];
    if (first) pick(first.id);
    close();
  };

  /* What can be done to one rule, wherever it was asked for.
   *
   * The panel's footer asks about the rule it is showing; a row's right-click
   * menu asks about the row under the pointer, which is not always the
   * selected one. So the rule is the argument rather than something read off
   * the page, and the two reach the same dialogs.
   */
  const actionsFor = (r: Rule): RuleActions => ({
    onEdit: () => setDialog({ kind: 'edit', rule: r }),
    // Named here, where every rule there is can be seen: a copy must not
    // take its original's name, and the library is what knows which names
    // are taken.
    onClone: () =>
      setDialog({
        kind: 'clone',
        rule: r,
        name: copyName(
          r.name,
          (rules.data ?? []).map((x) => x.name),
        ),
      }),
    onTest: () => setDialog({ kind: 'trial', rule: r, mode: 'test' }),
    onApprove: () => setDialog({ kind: 'trial', rule: r, mode: 'approve' }),
    onSendBack: () => setDialog({ kind: 'sendBack', rule: r }),
    onDelete: () => setDialog({ kind: 'delete', rule: r }),
  });

  /* And what a row's menu does, which is the same five things the panel's
   * footer does. View SQL is the one that is not a dialog: it selects the
   * rule and opens it on the tab that holds the query, which is what
   * clicking the row and then the tab would have done. */
  const rowActions: RuleRowActions = {
    onViewSql: (r) => {
      pick(r.id);
      setTab('sql');
    },
    onTest: (r) => actionsFor(r).onTest(),
    onClone: (r) => actionsFor(r).onClone(),
    // One rule out of the console, without ticking it first: the menu is on
    // the row under the pointer, so that is the rule the question is about.
    onExport: (r) => setDialog({ kind: 'export', rules: [r] }),
    onEdit: (r) => actionsFor(r).onEdit(),
    onDelete: (r) => actionsFor(r).onDelete(),
  };

  /* The same file the Export link serves, on the clipboard instead.
   *
   * A managed browser can refuse a download outright - "Couldn't download -
   * something went wrong, contact your organization" - and the rules are
   * then stuck in a console that has a button for getting them out. This
   * is the way out that no download policy is in the middle of: the page
   * asks for the bytes as it asks for anything else, and they go on the
   * clipboard to be pasted into a file. Where even that is refused, the
   * text is put on screen to be selected by hand. */
  async function copyFile(ids: number[]) {
    const name = rulesExportName(ids.length);
    try {
      const text = await rulesExportText(ids);
      try {
        await navigator.clipboard.writeText(text);
        toast(`${plural(ids.length, 'rule')} copied — paste into a file called ${name}`);
      } catch {
        setFileText({ name, text });
      }
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  /** Filling in the fields, which answers nothing on its own. */
  const narrowTo = (next: RuleFilters) => {
    clearFound();
    setFilters(next);
  };

  /** Asking it: the Search button, Enter in the box, or a lens, which is a
   *  question in one press. The rule that is open stays open - asking a
   *  question about the library should not shut the rule being read - and
   *  the answer always opens on its first page. */
  const search = (next: RuleFilters) => {
    clearFound();
    setFilters(next);
    setAsked(next);
    setSearched(true);
    setPage(1);
  };

  /** Back to the question. Not "search for everything": an empty table under
   *  empty pickers is the page as it opens, and the way out of a search that
   *  found nothing is the search. */
  const reset = () => {
    clearFound();
    setFilters(NO_FILTERS);
    setAsked(NO_FILTERS);
    setSearched(false);
    setPage(1);
  };

  /** The key that goes to the search box. The box is on the library, so a
   *  rule that has the page is closed first and the caret goes in once the
   *  box is there to put it in. */
  function focusSearch() {
    setOpened(null);
    requestAnimationFrame(() => searchBox.current?.focus());
  }

  /* The library's own keys: the button in the page header, the box in the
   * list's toolbar, and the three things worth doing to the rule in front of
   * you. Delete has none on purpose - it is the one of the five that cannot
   * be undone, and a key is a thing fingers find by accident. */
  const keys = [
    { key: 'n', label: 'Add a rule', run: () => setDialog({ kind: 'how' }) },
    // Straight past the question, for somebody who already has the file.
    { key: 'i', label: 'Import rules from a file', run: () => setDialog({ kind: 'import' }) },
    { key: '/', label: 'Search the rules', run: focusSearch },
    {
      key: 't',
      label: rule ? `Run test on ${rule.name}` : 'Run test — select a rule first',
      disabled: !rule,
      run: () => rule && actionsFor(rule).onTest(),
    },
    {
      key: 'c',
      label: rule ? `Clone ${rule.name}` : 'Clone — select a rule first',
      disabled: !rule || !canClone(rule),
      run: () => rule && actionsFor(rule).onClone(),
    },
    {
      key: 'e',
      label: rule ? `Edit ${rule.name}` : 'Edit — select a rule first',
      disabled: !rule || !canManage(me, rule),
      run: () => rule && actionsFor(rule).onEdit(),
    },
  ];

  const library = (
    <RuleTable
      rules={rules.data}
      shown={shown}
      entries={entries}
      selected={selected}
      onSelect={setChosen}
      onOpen={pick}
      filters={filters}
      answered={asked}
      onFilters={narrowTo}
      onSearch={search}
      onReset={reset}
      searched={searched}
      page={page}
      onPage={setPage}
      order={order}
      onOrder={(next) => {
        setOrder(next);
        setPage(1);
      }}
      onNew={() => setDialog({ kind: 'how' })}
      picked={picked}
      onPicked={setPicks}
      onExportPicked={() => setDialog({ kind: 'export', rules: forFile })}
      onApprovePicked={(picks) => setDialog({ kind: 'approveMany', rules: picks })}
      onDeletePicked={(picks) => setDialog({ kind: 'deleteMany', rules: picks })}
      me={me}
      actions={rowActions}
      searchBox={searchBox}
    />
  );

  return (
    <div className="page rule-page fill">
      {/* Rendered rather than called: this page returns early while it
          loads, and a hook may not be called on some renders only. */}
      <PageKeys shortcuts={keys} />
      {/* The page is the library, or it is one rule. Both want the width:
          a rule is a query, its bind variables and its history, and a
          library is seven facts about each of four hundred rules. Neither
          got it when they shared a screen down a dragged edge, and the half
          that was not being used was empty. */}
      <PageHeader
        title="Rule library"
        intro={
          rule ? (
            <RuleCrumb onBack={() => setOpened(null)} />
          ) : (
            <>
              Checks that run before data loads. Tested and approved before use.
              {me.role === 'admin' && waiting > 0 && <b> {waiting} awaiting approval.</b>}
            </>
          )
        }
        // Where every other page in the console keeps its one action, and
        // the only place it is always reachable: the list's toolbar goes
        // with the list when it is folded, and offering it a second time on
        // the overview put two of the same button on screen at once.
        /* One action, which asks how the rule is arriving. Writing one and
           importing a file of them are the same event - a rule entering the
           library - and offering both buttons here put the rarer of the two
           permanently in front of everybody while still leaving somebody
           with a file in their downloads folder to guess that it was
           possible. The question answers that, in one keystroke. */
        actions={
          rule ? undefined : (
            <>
              {/* The library itself, whatever is in the pickers: a tracker
                  is of every rule there is, because that is the thing being
                  tracked. Which file it leaves as is the dialog's question,
                  the same one a ticked handful is asked. */}
              <Button onClick={() => setDialog({ kind: 'export', rules: rules.data ?? [], whole: true })}>
                ⭳ Export
              </Button>
              <Button variant="primary" onClick={() => setDialog({ kind: 'how' })}>
                + New rule
              </Button>
            </>
          )
        }
      />
      {rule ? (
        <RuleDetails rule={rule} entries={entries} me={me} tab={tab} onTab={setTab} actions={actionsFor(rule)} />
      ) : (
        library
      )}

      {fileText && (
        <Modal
          open
          onOpenChange={(open) => !open && setFileText(null)}
          title={fileText.name}
          size="large"
          foot={<Button onClick={() => setFileText(null)}>Close</Button>}
        >
          <p className="field-hint">
            This browser would not let the page copy it, and would not take the download either. Select all of it
            (Ctrl+A) and paste it into a file called <b>{fileText.name}</b>.
          </p>
          <textarea className="rule-file-text mono" readOnly value={fileText.text} aria-label="The file's text" />
        </Modal>
      )}
      {dialog?.kind === 'how' && (
        <RuleStart onPick={(how) => setDialog({ kind: how === 'file' ? 'import' : 'new' })} onClose={close} />
      )}
      {/* Which file, asked wherever rules are on their way out: the row's
          menu, the picked bar, or the header. */}
      {dialog?.kind === 'export' && (
        <RuleExport rules={dialog.rules} whole={dialog.whole} onCopy={(ids) => void copyFile(ids)} onClose={close} />
      )}
      {dialog?.kind === 'new' && <RuleEditor entries={entries} onClose={written} />}
      {dialog?.kind === 'import' && <RuleImport onClose={imported} />}
      {dialog?.kind === 'edit' && <RuleEditor rule={dialog.rule} entries={entries} onClose={written} />}
      {dialog?.kind === 'clone' && (
        <RuleEditor copy={{ from: dialog.rule, name: dialog.name }} entries={entries} onClose={written} />
      )}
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
          // Back to the library: the rule that had the page is gone, so
          // there is nothing to come back to it for.
          onConfirm={() =>
            run(() => remove.mutateAsync(dialog.rule.id), 'Rule deleted').then(() => {
              setOpened(null);
              setChosen(null);
            })
          }
        >
          Delete <b>{dialog.rule.name}</b>?
          {dialog.rule.usage > 0 &&
            ` It is used in ${plural(dialog.rule.usage, 'workspace')} and will stop applying there.`}
        </ConfirmModal>
      )}
      {/* The ticked rules, approved or deleted in one call. Each is still a
          decision about each rule - the audit records them one by one, and
          the server names back anything it would not do - so the dialog
          says which rules, by name, before any of it happens. */}
      {dialog?.kind === 'approveMany' && (
        <ConfirmModal
          open
          onOpenChange={(open) => !open && close()}
          title={`Approve ${plural(dialog.rules.length, 'rule')}`}
          confirmLabel={`Approve ${dialog.rules.length}`}
          onConfirm={() =>
            run(
              () => approveMany.mutateAsync({ ids: dialog.rules.map((r) => r.id) }),
              (result) => bulkSaid(result, 'approved'),
            ).then(close)
          }
        >
          Approve <b>{named(dialog.rules)}</b>?{' '}
          {dialog.rules.length === 1
            ? 'Every workspace that uses it starts running it.'
            : 'Every workspace that uses one starts running it.'}
        </ConfirmModal>
      )}
      {dialog?.kind === 'deleteMany' && (
        <ConfirmModal
          open
          onOpenChange={(open) => !open && close()}
          title={`Delete ${plural(dialog.rules.length, 'rule')}`}
          confirmLabel={`Delete ${dialog.rules.length}`}
          danger
          onConfirm={() =>
            run(
              () => removeMany.mutateAsync(dialog.rules.map((r) => r.id)),
              (result) => bulkSaid(result, 'deleted'),
            ).then(close)
          }
        >
          Delete <b>{named(dialog.rules)}</b>?
          {(() => {
            // What this costs somewhere else: a rule in use stops checking
            // the workspaces that use it, and there is no undo for any of it.
            const used = dialog.rules.filter((rule) => rule.usage > 0);
            if (!used.length) return '';
            // "1 of them" is not a sentence about one rule.
            const only = dialog.rules.length === 1 ? used[0] : undefined;
            return only
              ? ` It is used in ${plural(only.usage, 'workspace')} and will stop applying there.`
              : ` ${plural(used.length, 'of them is', 'of them are')} used in workspaces and will stop applying there.`;
          })()}
        </ConfirmModal>
      )}
    </div>
  );
}
