/* The page the Rule Library opens on.
 *
 * The right half used to show the first rule of the list before anybody had
 * asked for a rule at all: whichever one happened to sort first, read as
 * though the library meant to start there. Nothing is selected on arrival
 * now, and this is what is there instead - the few things worth knowing
 * about the library before picking one rule out of it.
 *
 * It is written flat on the panel: a line of standing, then short lists
 * under plain headings. The first draft of it was a dashboard - four number
 * tiles, four bordered cards and a "+ New rule" of its own - which said "5"
 * three times and boxed every one of them. A panel inside a panel inside a
 * page is three borders to read past before the first fact, so there are no
 * boxes here at all: headings, hairlines, and air. Writing a rule is the
 * page header's business, where this console keeps every page's one action.
 *
 * Everything on it is a way into the list. A number narrows the list to the
 * rules it counted (and opens the filter panel, so what was applied is in
 * plain sight and can be undone), and a rule's name selects it. A count of
 * none is not a button - it is dimmed, because there is nothing behind it to
 * open. Nothing here changes a rule; the arithmetic is in `overview.ts`,
 * where it can be read without rendering anything.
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
          No rules yet. A rule checks the staged records before they load.
        </EmptyNote>
      </section>
    );
  }

  const standing = counts(rules, entries).filter((c) => c.id !== 'all');
  const queue = queues(rules, entries, me);
  const severities = bySeverity(rules, entries);
  const changed = recent(rules, 5);
  const cover = coverage(rules, entries);

  return (
    <section className="rule-panel rule-overview" aria-label="Rule library overview">
      <div className="rule-ov-body">
        <header className="rule-ov-top">
          <h2>
            <b>{rules.length}</b> {rules.length === 1 ? 'rule' : 'rules'} in the library
          </h2>

          {/* How the library stands, to scale: one reading of the bar says
              whether this is a library in force or a pile of drafts. */}
          <div
            className="rule-ov-bar"
            role="img"
            aria-label={standing.map((c) => `${c.count} ${c.label.toLowerCase()}`).join(', ')}
          >
            {standing
              .filter((c) => c.count > 0)
              .map((c) => (
                <span
                  key={c.id}
                  className={cx('rule-ov-seg', c.tone)}
                  style={{ flexGrow: c.count }}
                  title={`${c.count} ${c.label.toLowerCase()}`}
                />
              ))}
          </div>

          <ul className="rule-ov-legend">
            {standing.map((c) => (
              <li key={c.id}>
                <Key count={c} onNarrow={onNarrow} />
              </li>
            ))}
          </ul>

          {/* What a finding means, in the one line it takes to say it. */}
          <p className="rule-ov-means">
            {severities.map((s, at) => (
              <span key={s.id}>
                {at > 0 && <span className="rule-ov-sep"> · </span>}
                <Key count={s} onNarrow={onNarrow} quiet />
              </span>
            ))}
          </p>
        </header>

        {/* Two columns where the panel is wide enough for two, one where it
            is not: the list beside this one is dragged to whatever width
            suits the person reading it, so neither can be assumed. The short
            blocks share a column, so none of them is left hanging in the
            white space under the long one. */}
        <div className="rule-ov-grid">
          <div className="rule-ov-col">
            <section className="rule-ov-block" aria-labelledby="rule-ov-queue">
              <h3 id="rule-ov-queue">Worth a look</h3>
              {queue.length ? (
                <ul className="rule-ov-rows">
                  {queue.map((q) => (
                    <li key={q.id}>
                      <button type="button" className="rule-ov-row" onClick={() => onNarrow(q.filters)}>
                        <span className={cx('rule-ov-n', q.tone)}>{q.count}</span>
                        <span className="rule-ov-row-text">
                          <b>{q.label}</b>
                          <span className="dim">{q.note}</span>
                        </span>
                        {/* What the button does, added to the name rather
                            than replacing it. An `aria-label` here named it
                            something other than the words on it, and a name
                            that does not contain them is a name a speech
                            user cannot say (WCAG 2.5.3, Label in Name). */}
                        <span className="visually-hidden"> — show them</span>
                        <span className="rule-ov-go" aria-hidden="true">
                          ›
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="rule-ov-none">
                  Nothing is waiting on anybody: every rule has been tested, and none is sitting unapproved.
                </p>
              )}
            </section>

            {cover.length > 0 && (
              <section className="rule-ov-block" aria-labelledby="rule-ov-cover">
                <h3 id="rule-ov-cover">Most written against</h3>
                <ul className="rule-ov-chips">
                  {cover.map((c) => (
                    <li key={c.name}>
                      <button type="button" className="rule-ov-chip" onClick={() => onNarrow(c.filters)}>
                        {c.name}
                        <span className="rule-ov-chip-n">{c.count}</span>
                        {/* As the rows above: the name is the words on the
                            chip, then what pressing it does. */}
                        <span className="visually-hidden"> {plural(c.count, 'rule')} — show them</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>

          <section className="rule-ov-block" aria-labelledby="rule-ov-recent">
            <h3 id="rule-ov-recent">Changed lately</h3>
            <ul className="rule-ov-rows">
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
        </div>
      </div>
    </section>
  );
}

/** One count in a line of them: a dot, the number, what it counts. A button
 *  where there is something behind it, and dimmed where there is not — a
 *  "0 drafts" that opens an empty list is a button that lies. */
function Key({
  count,
  onNarrow,
  quiet = false,
}: {
  count: Count;
  onNarrow: (filters: RuleFilters) => void;
  /** The second line, which says what a finding means rather than how a rule
   *  stands: the same shape, said more softly. */
  quiet?: boolean;
}) {
  const many = count.count !== 1;
  const said = (many && count.plural) || count.label.toLowerCase();
  const inside = (
    <>
      <span className={cx('rule-ov-key-dot', count.tone)} aria-hidden="true" />
      <b>{count.count}</b> {said}
      {quiet && count.note && <span className="dim"> — {count.note}</span>}
    </>
  );
  if (!count.count) {
    return <span className={cx('rule-ov-key', 'is-none', quiet && 'is-quiet')}>{inside}</span>;
  }
  return (
    <button type="button" className={cx('rule-ov-key', quiet && 'is-quiet')} onClick={() => onNarrow(count.filters)}>
      {inside}
      {/* As above: the name is the words on it, and then what pressing it
          does. Named outright, the two disagreed. */}
      <span className="visually-hidden"> — show them</span>
    </button>
  );
}
