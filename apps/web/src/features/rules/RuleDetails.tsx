/* The right half of the Rule Library: the rule the list has selected.
 *
 * Four tabs, because a rule answers four different questions and each of them
 * used to need a dialog: what it is (Details), what it runs (SQL), what has
 * happened to it (Test history) and where it is in force (Usage). The two
 * that need the server are fetched for the selected rule alone - the list
 * carries hundreds, and neither belongs in it.
 *
 * Everything that changes a rule still goes through the workflow it already
 * had: the editor, the trial dialog that tests it against a workspace's rows,
 * the approval, the send-back, the delete confirmation. This panel is where
 * they are reached from, not a second way of doing them.
 */

import { Button, cx, EmptyNote, Tag, useToast } from '@charlie/ui';
import { useEffect, useState, type ReactNode } from 'react';

import type { Me } from '../../api/auth';
import { useRuleHistory, useRuleUsage, type ComponentPath, type Rule } from '../../api/core';
import { formatStamp, plural, relTime } from '../../lib/format';
import { braced, KIND_SAID } from './bindText';
import { canClone, canManage, STATE } from './library';
import { reachLabel, reachOf } from './reach';

const TABS = [
  { id: 'details', label: 'Details' },
  { id: 'sql', label: 'SQL' },
  { id: 'history', label: 'Test history' },
  { id: 'usage', label: 'Usage' },
] as const;

export type RuleTab = (typeof TABS)[number]['id'];

export interface RuleActions {
  onEdit: () => void;
  /** Open the editor on a copy of this rule, as a new draft. */
  onClone: () => void;
  onTest: () => void;
  onApprove: () => void;
  onSendBack: () => void;
  onDelete: () => void;
}

export function RuleDetails({
  rule,
  entries,
  me,
  tab,
  onTab,
  actions,
  onBack,
  backLabel = '‹ All rules',
}: {
  rule: Rule;
  entries: ComponentPath[];
  me: Me;
  tab: RuleTab;
  onTab: (tab: RuleTab) => void;
  actions: RuleActions;
  /** Where back goes: to the list on a narrow screen, where the two cannot
   *  both be shown, and to the library's overview on a wide one. */
  onBack?: () => void;
  backLabel?: string;
}) {
  const state = STATE[rule.status];
  const where = reachLabel(reachOf(rule), entries);
  // A built-in rule is generated per component as it runs, so there is
  // nothing of it to edit or delete; the old library offered neither either.
  // Said in `library` rather than here, because the row's right-click menu
  // offers the same actions and the two must not disagree about them.
  const own = canManage(me, rule);
  // Copying it is offered to anybody who can write a rule, which is anybody
  // on staff - a copy is a new draft of their own, and the rule it was taken
  // from is untouched. Starting from somebody else's approved rule is the
  // point: it is the one that has been proved. A built-in rule has no one
  // query to copy, so there is nothing here to take.
  const copyable = canClone(rule);

  return (
    <section className="rule-panel rule-detail" aria-label={`${rule.name} — rule`}>
      <header className="rule-detail-head">
        {onBack && (
          <Button size="sm" onClick={onBack}>
            {backLabel}
          </Button>
        )}
        <span className={cx('rule-dot', state.tone)} aria-hidden="true" />
        <div className="rule-detail-title">
          <h2>{rule.name}</h2>
          <div className="rule-detail-where">
            {where ? (
              <>
                <span className="dim">{where.trail}</span>
                {where.name}
              </>
            ) : (
              'Built in: generated for each component as it runs'
            )}
          </div>
        </div>
        <span className={cx('rule-badge', state.tone)}>{state.label}</span>
      </header>

      <div className="rule-tabs" role="tablist" aria-label="What to show about this rule">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`rule-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls="rule-tabpanel"
            className={cx('rule-tab', tab === t.id && 'is-active')}
            onClick={() => onTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div
        className="rule-tabpanel"
        id="rule-tabpanel"
        role="tabpanel"
        aria-labelledby={`rule-tab-${tab}`}
        tabIndex={0}
      >
        {tab === 'details' && <Details rule={rule} where={where?.name ?? ''} />}
        {tab === 'sql' && <Sql rule={rule} />}
        {tab === 'history' && <History rule={rule} />}
        {tab === 'usage' && <Usage rule={rule} />}
      </div>

      <footer className="rule-actions">
        {own && (
          <Button size="sm" variant="danger" onClick={actions.onDelete}>
            Delete
          </Button>
        )}
        <span className="rule-actions-gap" />
        {/* The old library opened the SQL in a dialog of its own. It has a
            tab now, so this is the same thing said where somebody who came
            for the query is looking. */}
        {tab !== 'sql' && (
          <Button size="sm" onClick={() => onTab('sql')}>
            View SQL
          </Button>
        )}
        {/* Always, whatever the rule's standing. An approved rule is the one
            most worth trying: it is the one running against people's loads,
            the workspace it was proved against may have been reloaded a dozen
            times since, and a test costs nothing and changes nothing - it
            reads rows in a sandbox and writes down when it last passed. */}
        <Button size="sm" onClick={actions.onTest}>
          Run test
        </Button>
        {/* An administrator's two answers to a rule, on anything not already
            approved - a draft as much as one awaiting approval. The gate used
            to be "awaiting approval", which meant an administrator who had
            just written a rule, or who was reading somebody else's draft, was
            offered neither answer until a test had been run from here: the
            one thing they wanted to do was the one thing missing. Approving a
            draft tests it first (`RuleTrial`), so nothing is approved on
            nothing. */}
        {me.role === 'admin' && rule.status !== 'approved' && (
          <>
            <Button size="sm" onClick={actions.onSendBack}>
              Send back
            </Button>
            <Button size="sm" variant="primary" onClick={actions.onApprove}>
              Approve
            </Button>
          </>
        )}
        {/* Beside Edit, because the two open the same editor - on this rule,
            or on a copy of it that saves as a draft of its own. */}
        {copyable && (
          <Button size="sm" onClick={actions.onClone}>
            Clone
          </Button>
        )}
        {own && (
          <Button size="sm" onClick={actions.onEdit}>
            Edit
          </Button>
        )}
      </footer>
    </section>
  );
}

/** A label and what it says, where there is something to say. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

function Details({ rule, where }: { rule: Rule; where: string }) {
  return (
    <>
      <dl className="rule-facts">
        <Fact label="What it checks">{rule.description || <span className="dim">Nothing written down</span>}</Fact>
        {where && <Fact label="Written for">{where}</Fact>}
        <Fact label="Validation type">
          {rule.severity === 'error' ? 'Error — the record is left out of the load' : 'Warning — the record loads'}
        </Fact>
        {rule.severity === 'error' && rule.includeInDat && (
          <Fact label="And yet">
            <span className="rule-badge is-warning">loads anyway</span> which stops the component being validated
          </Fact>
        )}
        <Fact label="Written by">{rule.authorName || 'system'}</Fact>
        <Fact label="Last changed">
          <span title={formatStamp(rule.updatedAt)}>{relTime(rule.updatedAt)}</span>
        </Fact>
        <Fact label="Last tested">
          {rule.testedAt ? (
            <span title={`${formatStamp(rule.testedAt)}${rule.testedBy ? ` by ${rule.testedBy}` : ''}`}>
              {relTime(rule.testedAt)} against <b>{rule.testedWorkspaceName || 'test rows'}</b>
            </span>
          ) : (
            <span className="dim">Never tested</span>
          )}
        </Fact>
        <Fact label="Used in">
          {rule.usage ? plural(rule.usage, 'workspace component') : <span className="dim">Nothing yet</span>}
        </Fact>
        {rule.reviewedBy && (
          <Fact label={rule.status === 'approved' ? 'Approved by' : 'Last reviewed by'}>{rule.reviewedBy}</Fact>
        )}
        {rule.reviewNote && rule.status !== 'approved' && <Fact label="Sent back with">{rule.reviewNote}</Fact>}
        {rule.reason && <Fact label="Reason shown per record">{rule.reason}</Fact>}
        {rule.generatedBy === 'claude' && (
          <Fact label="Written by Claude">
            <Tag>NLP</Tag>
          </Fact>
        )}
      </dl>
      <Binds rule={rule} />
      <Expression rule={rule} compact />
    </>
  );
}

/* The values the rule compares against, and what each one is configured as.
 *
 * On Details rather than tucked under the SQL, because this is where someone
 * asks "what would I have to change for another customer" - and the answer
 * is these rows, not the query below them. Read-only here: a value is
 * changed in the editor, which is the one place it is held. */
function Binds({ rule }: { rule: Rule }) {
  if (!rule.binds.length) return null;
  return (
    <section className="rule-binds" aria-label="Bind variables">
      <h3>Values it compares against</h3>
      <p className="field-hint">
        Named in the SQL instead of written into it, so the same rule runs for a customer who calls these things
        something else. Configured here, and read by every workspace the rule runs in.
      </p>
      <dl className="rule-facts">
        {rule.binds.map((bind) => (
          <Fact key={bind.name} label={braced(bind.name)}>
            <span className="mono">{bind.value || <span className="dim">empty</span>}</span>
            <span className="dim">
              {' '}
              &middot; {KIND_SAID[bind.kind]}
              {bind.description ? ` — ${bind.description}` : ''}
            </span>
          </Fact>
        ))}
      </dl>
    </section>
  );
}

function Sql({ rule }: { rule: Rule }) {
  if (rule.scope === 'common') {
    return (
      <>
        <p className="pick-intro">
          Built in: its SQL is generated for each component when it runs, from that component&apos;s own shape, so there
          is no one query to show here. What it checks is the same everywhere; which columns it checks is not.
        </p>
        <div className="code-block">-- generated per component ({rule.kind || 'built-in'})</div>
      </>
    );
  }
  return <Expression rule={rule} />;
}

/** The query itself, as the library stores it. Read-only: editing it is the
 *  editor's job, where it is checked against the schema and sends the rule
 *  back to draft. */
function Expression({ rule, compact = false }: { rule: Rule; compact?: boolean }) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(rule.sql);
      setCopied(true);
    } catch {
      // No clipboard (an insecure origin, or a browser that refuses): say so
      // rather than leaving the button looking as though it worked.
      toast('This browser would not let the page copy it — select it instead', 'error');
    }
  }

  if (rule.scope === 'common') {
    return <div className="code-block">-- generated per component ({rule.kind || 'built-in'})</div>;
  }
  return (
    <section className="rule-expression" aria-label="Rule expression">
      <div className="rule-expression-head">
        <span className="rule-expression-title">Rule expression · PostgreSQL</span>
        <Button size="sm" onClick={copy} disabled={!rule.sql}>
          {copied ? '✓ Copied' : 'Copy'}
        </Button>
      </div>
      <pre className={cx('code-block', 'rule-code', compact && 'is-compact')}>{rule.sql || '-- no SQL captured'}</pre>
    </section>
  );
}

function History({ rule }: { rule: Rule }) {
  const history = useRuleHistory(rule.id);
  if (history.isPending) return <p className="field-hint">Loading…</p>;
  if (history.error) return <p className="field-hint is-warn">{history.error.message}</p>;
  const events = history.data ?? [];
  if (!events.length) {
    return (
      <EmptyNote>
        Nothing yet. A rule&apos;s history starts at its first test — Run test below tries it against a workspace&apos;s
        own staged rows.
      </EmptyNote>
    );
  }
  return (
    <table className="table rule-table">
      <thead>
        <tr>
          <th>When</th>
          <th>What</th>
          <th>Who</th>
          <th>Against</th>
        </tr>
      </thead>
      <tbody>
        {events.map((event) => (
          <tr key={event.id}>
            <td title={formatStamp(event.at)}>{relTime(event.at)}</td>
            <td>
              <span className={cx('rule-badge', event.action === 'approve' ? 'is-approved' : 'is-waiting')}>
                {event.action === 'test' ? 'Tested' : event.action === 'approve' ? 'Approved' : 'Sent back'}
              </span>
              {event.status && event.action === 'test' && <span className="dim"> → {saidStatus(event.status)}</span>}
              {event.note && <div className="dim">{event.note}</div>}
            </td>
            <td>{event.by}</td>
            <td>{event.action === 'test' ? event.workspace || <span className="dim">test rows</span> : '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A status as the trail spelled it, in the words the library uses. */
function saidStatus(status: string): string {
  return status === 'configured' ? 'awaiting approval' : status;
}

function Usage({ rule }: { rule: Rule }) {
  const usage = useRuleUsage(rule.id);
  if (usage.isPending) return <p className="field-hint">Loading…</p>;
  if (usage.error) return <p className="field-hint is-warn">{usage.error.message}</p>;
  const rows = usage.data ?? [];
  if (!rows.length) {
    return (
      <EmptyNote>
        {rule.usage > 0
          ? `Attached in ${plural(rule.usage, 'workspace component')}, none of them in a workspace you are a member of.`
          : 'Not attached anywhere yet. A workspace picks its rules on a component’s Rules step.'}
      </EmptyNote>
    );
  }
  return (
    <table className="table rule-table">
      <thead>
        <tr>
          <th>Workspace</th>
          <th>Component</th>
          <th>State</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={`${row.workspaceId}-${row.componentId}`}>
            <td>{row.workspaceName}</td>
            <td className="mono">{row.componentName}</td>
            <td>
              {row.active ? (
                <span className="rule-badge is-approved">On</span>
              ) : (
                <span className="rule-badge is-draft">Switched off</span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
