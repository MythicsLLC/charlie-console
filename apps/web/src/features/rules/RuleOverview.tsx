/* The page the Rule Library opens on.
 *
 * The right half used to show the first rule of the list before anybody had
 * asked for a rule at all: whichever one happened to sort first, read as
 * though the library meant to start there. Nothing is selected on arrival
 * now, and this is what is there instead - the few things worth knowing
 * about four hundred checks before picking one of them out.
 *
 * Everything on it is a way into the list. A number narrows the list to the
 * rules it counted (and opens the filter panel, so what was applied is in
 * plain sight and can be undone), and a rule's name selects it. Nothing here
 * changes a rule; the arithmetic is in `overview.ts`, where it can be read
 * without rendering anything.
 */

import { Button, cx, EmptyNote } from '@charlie/ui';

import type { Me } from '../../api/auth';
import type { ComponentPath, Rule } from '../../api/core';
import { plural, relTime } from '../../lib/format';
import { STATE, type RuleFilters } from './library';
import { bySeverity, counts, coverage, queues, recent, type Count } from './overview';
import { reachLabel, reachOf } from './reach';

export function RuleOverview({
  rules,
  entries,
  me,
  onNarrow,
  onSelect,
  onNew,
}: {
  rules: Rule[];
  entries: ComponentPath[];
  me: Me;
  /** Narrow the list beside this one to what a number counted. */
  onNarrow: (filters: RuleFilters) => void;
  onSelect: (id: number) => void;
  onNew: () => void;
}) {
  if (!rules.length) {
    return (
      <section className="rule-panel rule-detail is-empty" aria-label="Rule library overview">
        <EmptyNote
          action={
            <Button variant="primary" onClick={onNew}>
              + New rule
            </Button>
          }
        >
          No rules yet. A rule is a check that runs over staged rows before they load — write one by hand, or describe
          it and let Claude write the SQL.
        </EmptyNote>
      </section>
    );
  }

  const totals = counts(rules, entries);
  const queue = queues(rules, entries, me);
  const severities = bySeverity(rules, entries);
  const changed = recent(rules);
  const cover = coverage(rules, entries);
  const approved = totals.find((c) => c.id === 'approved')?.count ?? 0;
  const share = Math.round((approved / rules.length) * 100);

  return (
    <section className="rule-panel rule-overview" aria-label="Rule library overview">
      <header className="rule-ov-head">
        <div className="rule-ov-head-text">
          <h2>What is in the library</h2>
          <p>
            {plural(rules.length, 'rule')} written here, {share}% of them approved and ready for a workspace to pick up.
            Choose one on the left to see what it checks.
          </p>
        </div>
        <Button size="sm" variant="primary" onClick={onNew}>
          + New rule
        </Button>
      </header>

      <div className="rule-ov-body">
        <section className="rule-ov-counts" aria-label="Totals">
          {totals.map((c) => (
            <Tally key={c.id} count={c} onNarrow={onNarrow} />
          ))}
        </section>

        {queue.length > 0 && (
          <section className="rule-ov-card" aria-labelledby="rule-ov-queue">
            <div className="rule-ov-card-head">
              <h3 id="rule-ov-queue">Worth a look</h3>
              <span className="dim">Each one opens the rules it counted</span>
            </div>
            <ul className="rule-ov-queue">
              {queue.map((q) => (
                <li key={q.id}>
                  <button type="button" className="rule-ov-row" onClick={() => onNarrow(q.filters)}>
                    <span className={cx('rule-badge', q.tone)}>{q.count}</span>
                    <span className="rule-ov-row-text">
                      <b>{q.label}</b>
                      <span className="dim">{q.note}</span>
                    </span>
                    <span className="rule-ov-row-go" aria-hidden="true">
                      ›
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <div className="rule-ov-grid">
          <section className="rule-ov-card" aria-labelledby="rule-ov-recent">
            <div className="rule-ov-card-head">
              <h3 id="rule-ov-recent">Changed lately</h3>
              <span className="dim">Newest first</span>
            </div>
            <ul className="rule-ov-recent">
              {changed.map((rule) => {
                const state = STATE[rule.status];
                const where = reachLabel(reachOf(rule), entries);
                return (
                  <li key={rule.id}>
                    <button type="button" className="rule-ov-row" onClick={() => onSelect(rule.id)}>
                      <span className={cx('rule-dot', state.tone)} aria-hidden="true" />
                      <span className="rule-ov-row-text">
                        <b>{rule.name}</b>
                        <span className="dim">
                          {where?.name ?? 'Built in'} · {rule.authorName || 'system'} · {relTime(rule.updatedAt)}
                        </span>
                      </span>
                      <span className={cx('rule-badge', state.tone)}>{state.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>

          <div className="rule-ov-col">
            <section className="rule-ov-card" aria-labelledby="rule-ov-sev">
              <div className="rule-ov-card-head">
                <h3 id="rule-ov-sev">What a finding means</h3>
              </div>
              <div className="rule-ov-sevs">
                {severities.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={cx('rule-ov-sev', s.tone)}
                    onClick={() => onNarrow(s.filters)}
                  >
                    <b>{s.count}</b>
                    <span>{s.label}</span>
                    <small>{s.note}</small>
                  </button>
                ))}
              </div>
            </section>

            {cover.length > 0 && (
              <section className="rule-ov-card" aria-labelledby="rule-ov-cover">
                <div className="rule-ov-card-head">
                  <h3 id="rule-ov-cover">Most written against</h3>
                </div>
                <ul className="rule-ov-cover">
                  {cover.map((c) => (
                    <li key={c.name}>
                      <button type="button" className="rule-ov-chip" onClick={() => onNarrow(c.filters)}>
                        {c.name}
                        <span className="rule-ov-chip-n">{c.count}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

/** One of the four numbers across the top. A button, because every number on
 *  this page is a way into the list. */
function Tally({ count, onNarrow }: { count: Count; onNarrow: (filters: RuleFilters) => void }) {
  return (
    <button
      type="button"
      className={cx('rule-ov-count', count.tone)}
      onClick={() => onNarrow(count.filters)}
      aria-label={`${count.count} ${count.label} — show them`}
    >
      <b>{count.count}</b>
      <span>{count.label}</span>
      <small>{count.note}</small>
    </button>
  );
}
