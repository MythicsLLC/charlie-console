/* The rule library. Anyone on staff writes rules; "Test" checks the SQL and
 * moves a draft to awaiting approval; an administrator approves or sends it
 * back. The guided builder and AI assistant arrive in Phase 3. */

import { Button, ConfirmModal, EmptyNote, Modal, PageHeader, Panel, StatePill, Tag, UserChip } from '@charlie/ui';
import { useState, type FormEvent } from 'react';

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
  useUpdateRule,
  type ComponentPath,
  type Rule,
  type RuleCheck,
} from '../api/core';
import { plural } from '../lib/format';
import { PageState } from '../lib/Loading';
import { quietly, useRun } from '../lib/useRun';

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
  const [componentId, setComponentId] = useState<number>(rule?.componentId ?? entries[0]?.component.id ?? 0);
  const [sql, setSql] = useState(rule?.sql ?? '');
  const busy = create.isPending || update.isPending;
  const sqlChanged = !!rule && sql.trim() !== rule.sql;

  function submit(event?: FormEvent) {
    event?.preventDefault();
    quietly(
      run(
        () =>
          rule
            ? update.mutateAsync({ id: rule.id, name, description, ...(sqlChanged ? { sql } : {}) })
            : create.mutateAsync({ name, description, componentId, sql }),
        rule ? `Saved "${name.trim()}"` : `Added "${name.trim()}" as a draft`,
      ).then(onClose),
    );
  }

  return (
    <Modal
      open
      size="large"
      onOpenChange={(open) => !open && onClose()}
      title={rule ? `Edit ${rule.name}` : 'New rule'}
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => submit()} disabled={busy || !name.trim() || !sql.trim()}>
            {rule ? 'Save rule' : 'Add rule'}
          </Button>
        </>
      }
    >
      <form className="form-grid" onSubmit={submit}>
        <div className="form-field">
          <label htmlFor="r_name">Rule name</label>
          <input
            id="r_name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Person number required"
            autoFocus
          />
        </div>
        <div className="form-field">
          <label htmlFor="r_component">Component</label>
          <select
            id="r_component"
            value={componentId}
            onChange={(e) => setComponentId(Number(e.target.value))}
            disabled={!!rule}
          >
            {entries.map((e) => (
              <option key={e.component.id} value={e.component.id}>
                {e.module.name} › {e.businessObject.name} › {e.component.name}
              </option>
            ))}
          </select>
        </div>
        <div className="form-field full">
          <label htmlFor="r_desc">What it checks</label>
          <input
            id="r_desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Person number must always be present"
          />
        </div>
        <div className="form-field full">
          <label htmlFor="r_sql">SQL</label>
          <textarea
            id="r_sql"
            className="code-block"
            rows={9}
            spellCheck={false}
            value={sql}
            onChange={(e) => setSql(e.target.value)}
            placeholder={'SELECT line_number, person_number\nFROM stg_person_name\nWHERE person_number IS NULL'}
          />
          <span className="field-hint">
            One PostgreSQL SELECT that returns the offending rows.{' '}
            {sqlChanged && rule?.status !== 'draft'
              ? 'Changing the SQL sends the rule back to draft; it has to be tested and approved again.'
              : 'It is checked when you save.'}
          </span>
        </div>
        <button type="submit" hidden />
      </form>
    </Modal>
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
            attributes, so it fits any component. The per-component preview arrives with attributes in Phase 2.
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

function TestResult({ rule, result, onClose }: { rule: Rule; result: RuleCheck; onClose: () => void }) {
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${rule.name} — test`}
      foot={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className={`verdict ${result.ok ? 'ok' : 'err'}`}>
        <b>{result.ok ? 'Checked' : 'Did not pass'}</b>
        {result.ok
          ? ` One read-only SELECT${result.tables.length ? ` over ${result.tables.join(', ')}` : ''}. Running it against staged rows arrives in Phase 3.`
          : ` ${result.errors.join(' ')}`}
      </div>
      {result.ok && result.status === 'configured' && (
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
  | { kind: 'tested'; rule: Rule; result: RuleCheck };

export function RulesPage() {
  const me = useSignedIn();
  const rules = useRules();
  const catalog = useCatalog();
  const test = useTestRule();
  const approve = useApproveRule();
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
    if (filter === 'common') return r.scope === 'common';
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
              <option value="common">Common rules</option>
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
              const path = pathOf(rule);
              const editable = canEdit(me, rule);
              return (
                <div className="row-item" key={rule.id}>
                  <div className="row-main">
                    <div>
                      <div className="row-title">
                        {rule.name} {rule.scope === 'common' && <Tag>common</Tag>}
                        <StatePill label={STATE_LABEL[rule.status]} />
                      </div>
                      <div className="row-meta">{rule.description || 'No description'}</div>
                      <div className="row-meta">
                        {rule.scope === 'common' || !path ? (
                          'any component'
                        ) : (
                          <>
                            {path.module.name} › {path.businessObject.name} ›{' '}
                            <span className="mono">{path.component.name}</span>
                          </>
                        )}{' '}
                        ·{' '}
                        {rule.usage ? `used ${plural(rule.usage, 'time')}` : <span className="dim">not used yet</span>}{' '}
                        · <UserChip name={rule.authorName || 'system'} admin={rule.authorName === 'admin'} />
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
                      <Button
                        size="sm"
                        disabled={test.isPending}
                        onClick={() =>
                          quietly(
                            run(() => test.mutateAsync(rule.id)).then((result) =>
                              setDialog({ kind: 'tested', rule, result }),
                            ),
                          )
                        }
                      >
                        Test
                      </Button>
                    )}
                    {me.role === 'admin' && rule.status === 'configured' && (
                      <>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() =>
                            quietly(
                              run(
                                () => approve.mutateAsync({ id: rule.id }),
                                (r) => `"${r.name}" approved — workspaces can use it now`,
                              ),
                            )
                          }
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
      {dialog?.kind === 'tested' && <TestResult rule={dialog.rule} result={dialog.result} onClose={close} />}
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
