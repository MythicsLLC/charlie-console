/* The Rule Library: every rule there is, across the page.
 *
 * It was a 440px column beside a panel, and the shape was the problem. A
 * rule needs width - it is a name, a description, a query, its bind
 * variables and its history - and so does a library of four hundred, which
 * is seven facts about each of them. Neither got it. The column held a
 * two-line card and a drag handle; the panel beside it held the library's
 * overview until somebody picked a rule, and then held the rule, and the
 * overview - the only sight of what was waiting on anybody - was gone for
 * the rest of the session.
 *
 * So neither half exists now. The library is the page, and the rule is the
 * page, and you go between them. What that bought:
 *
 *   - The library is a table. Seven columns somebody can read down - which
 *     rules has nobody tested, what is this component carrying, what changed
 *     this week - and sort by, instead of seven facts stacked in a card.
 *   - The overview is not a screen. It is the row of lenses over the table,
 *     which is on the page whether or not a rule is open.
 *   - The rule gets the whole width when it is open.
 *   - The pane went with the split: no fold, no rail, no peek, no handle to
 *     drag, and no second layout for a narrow window, because one column of
 *     full-width rows is already what a narrow window wants.
 *
 * The table is a real `<table>` with a `role="grid"` on it: one tab stop,
 * the arrows walking the selection through `aria-activedescendant`, Space
 * ticking the row the arrows reached, and the Menu key opening the row's
 * own menu - as the list had, because none of that was the problem.
 */

import { Button, Checkbox, ContextMenu, cx, EmptyNote, Tag, type MenuEntry } from '@charlie/ui';
import { useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';

import type { Me } from '../../api/auth';
import {
  rulesExportName,
  rulesExportUrl,
  rulesSheetName,
  rulesSheetUrl,
  type ComponentPath,
  type Rule,
} from '../../api/core';
import { plural, relTime } from '../../lib/format';
import {
  canApprove,
  canClone,
  canExport,
  canManage,
  pickedFor,
  PAGE_SIZES,
  pageHolding,
  pageOf,
  pages,
  NO_FILTERS,
  pickedRules,
  pickShown,
  shownPicks,
  sortStart,
  STATE,
  stepped,
  togglePick,
  writtenFor,
  type RuleFilters,
  type RuleOrder,
  type RuleSortKey,
} from './library';
import { lenses, lensOf, NO_LIFECYCLE, type Lens } from './lenses';
import { AnimatePresence, m } from 'motion/react';

import { useFieldTravel } from './motion';
import { RuleFinder } from './RuleFinder';

/* What a row offers on a right-click, and who it asks to do it.
 *
 * The same five things the rule's own page offers in its footer, on the
 * row, so acting on a rule does not mean opening it, reading it and finding
 * the button. Each one is handed the rule of the row it was chosen on, not
 * the selected one: a right-click is about what is under the pointer. */
export interface RuleRowActions {
  /** Open the rule at its SQL. */
  onViewSql: (rule: Rule) => void;
  onTest: (rule: Rule) => void;
  onClone: (rule: Rule) => void;
  onEdit: (rule: Rule) => void;
  onDelete: (rule: Rule) => void;
}

/** The menu for one row. What a rule may have done to it is `library`'s to
 *  say, so this and the rule's own footer cannot drift apart: a built-in
 *  rule has nothing to edit, delete or copy, and a stranger's approved rule
 *  can still be read, tested and copied. */
function rowMenu(rule: Rule, me: Me, on: RuleRowActions): MenuEntry[] {
  const own = canManage(me, rule);
  const menu: MenuEntry[] = [
    { label: 'View SQL', icon: '▤', onSelect: () => on.onViewSql(rule) },
    { label: 'Run test', icon: '▷', onSelect: () => on.onTest(rule) },
  ];
  if (canClone(rule)) menu.push({ label: 'Clone', icon: '⧉', onSelect: () => on.onClone(rule) });
  // One rule to a file, for the common case: somebody reading a rule who
  // wants that rule, rather than a ticked set of them. There are two files
  // and that is the whole of it, so there are two entries - a question in
  // front of two answers is a third thing to read. Both are real links
  // (`MenuAction.href`), so the browser takes them with the session cookie
  // and nothing here makes an anchor to click on anybody's behalf.
  if (canExport(rule)) {
    menu.push(
      { label: 'Export to Excel', icon: '▦', href: rulesSheetUrl([rule.id]), file: rulesSheetName(1) },
      { label: 'Export JSON', icon: '⭳', href: rulesExportUrl([rule.id]), file: rulesExportName(1) },
    );
  }
  if (own) {
    menu.push({ label: 'Edit', icon: '✎', onSelect: () => on.onEdit(rule) });
    // Last, and behind a rule: it is the one of the five that cannot be
    // undone, and the one a slipped click must not land on.
    menu.push('separator', { label: 'Delete', icon: '✕', danger: true, onSelect: () => on.onDelete(rule) });
  }
  return menu;
}

/** One of the two things a tickful of rules can have done to it.
 *
 *  The count is the promise: "Approve 1" of three picked approves one. With
 *  none of them up for it the button stays, greyed, with its `why` - the
 *  title sits on the wrapper because a disabled button shows no tooltip of
 *  its own, and the reason is the whole point of the greyed state. */
function PickedAction({
  label,
  count,
  why,
  danger,
  onRun,
}: {
  label: string;
  count: number;
  why: string;
  danger?: boolean;
  onRun: () => void;
}) {
  return (
    <span className={cx('rule-picked-why', danger && 'rule-picked-danger')} title={why}>
      <Button size="sm" variant={danger ? 'danger' : 'default'} disabled={count === 0} onClick={onRun}>
        {count ? `${label} ${count}` : label}
      </Button>
    </span>
  );
}

/** A column heading that sorts. The arrow is on the column doing the
 *  sorting and nowhere else, and `aria-sort` says the same thing to a screen
 *  reader - a heading that is a button with no state is a heading that
 *  silently reorders the table under somebody. */
function SortHead({
  by,
  order,
  onOrder,
  className,
  children,
}: {
  by: RuleSortKey;
  order: RuleOrder;
  onOrder: (next: RuleOrder) => void;
  className?: string;
  children: ReactNode;
}) {
  const on = order.by === by;
  return (
    <th scope="col" className={className} aria-sort={on ? (order.desc ? 'descending' : 'ascending') : 'none'}>
      <button
        type="button"
        className={cx('rule-sort', on && 'is-on')}
        // Clicking the column that is already sorting turns it round;
        // clicking another starts it the way that column is usually wanted.
        onClick={() => onOrder(on ? { by, desc: !order.desc } : { by, desc: sortStart(by) })}
      >
        {children}
        <span className="rule-sort-mark" aria-hidden="true">
          {on ? (order.desc ? '↓' : '↑') : ''}
        </span>
      </button>
    </th>
  );
}

export function RuleTable({
  rules,
  shown,
  entries,
  selected,
  onSelect,
  onOpen,
  filters,
  answered,
  onFilters,
  onSearch,
  onReset,
  searched,
  page,
  onPage,
  pageSize,
  onPageSize,
  order,
  onOrder,
  onNew,
  picked,
  onPicked,
  onCopyPicked,
  onApprovePicked,
  onDeletePicked,
  me,
  actions,
  searchBox,
}: {
  /** Every rule there is, for the lenses' counts and the pickers' choices. */
  rules: Rule[];
  /** The ones the lens, the finder and the order leave, in that order. */
  shown: Rule[];
  entries: ComponentPath[];
  /** The row the keyboard is standing on. Highlighted, not opened: walking
   *  a table of four hundred rules must not fetch four hundred rules' worth
   *  of history on the way past. */
  selected: number | null;
  onSelect: (id: number) => void;
  /** Open this rule, which takes the page. A click on a row, Enter on the
   *  row the arrows reached, or "View SQL" from its menu. */
  onOpen: (id: number) => void;
  /* What is in the fields, which is not the same thing as what the table is
     showing. The pickers are filled in and then run: `filters` is the
     question being written, `onSearch` is asking it, and the rules below
     answer whichever question was last asked. */
  filters: RuleFilters;
  /** The question the rows below are the answer to, which is what the
   *  lenses count inside. Not the one being written: counts that moved on
   *  every keystroke described a table nobody was looking at yet, and read
   *  four hundred rules' worth of SQL five times over to do it. */
  answered: RuleFilters;
  onFilters: (next: RuleFilters) => void;
  /** Ask it. Handed the filters to ask rather than reading them back,
   *  because a lens asks a question it is setting in the same breath. */
  onSearch: (next: RuleFilters) => void;
  /** Empty the fields and go back to the question: no table at all. */
  onReset: () => void;
  /** Whether a question has been asked yet. Until one has, the library is
   *  not shown: four hundred rules on arrival are four hundred rules nobody
   *  asked for. */
  searched: boolean;
  /* Which page of the answer is in front of somebody, counted from 1. A
     library of this size is read a page at a time: five hundred rows in
     one scroll is a scrollbar with no landmarks in it, and the row somebody
     wants is on none of the screens they have looked at. */
  page: number;
  onPage: (next: number) => void;
  /** How many rows a page holds: one of `PAGE_SIZES`. */
  pageSize: number;
  onPageSize: (next: number) => void;
  order: RuleOrder;
  onOrder: (next: RuleOrder) => void;
  onNew: () => void;
  /* Which rules are ticked for export, and the link that takes them.
   *
   * A tick is not the selection: one rule is selected - the one that opens -
   * and any number are picked, which means "this one goes in the file" and
   * nothing more. Held by the page, because the page is what refetches the
   * library and what the file is asked for from. */
  picked: ReadonlySet<number>;
  onPicked: (next: Set<number>) => void;
  /** The bundle on the clipboard instead of as a file, for a browser that
   *  will not take a download. Neither file comes through here: both are
   *  links in the bar, and the browser answers them. */
  onCopyPicked: (ids: number[]) => void;
  /* The other two things a tickful of rules is for. Each is handed the
   * rules it would really act on, worked out here so the button and what
   * happens next cannot disagree about which ones they are. */
  onApprovePicked: (rules: Rule[]) => void;
  onDeletePicked: (rules: Rule[]) => void;
  /** Who is reading: what a row may offer depends on it. */
  me: Me;
  /** What a row's right-click menu does. */
  actions: RuleRowActions;
  /** The page's handle on the search box, for the key that focuses it. */
  searchBox?: RefObject<HTMLInputElement | null>;
}) {
  const body = useRef<HTMLTableSectionElement>(null);
  const lens = lensOf(filters);
  const tabs = lenses(rules, entries, me, answered);
  /* The rows in front of somebody: one page of the answer. Everything the
     table does - the ticks over the column, the arrows, Space, Home and
     End - is about these and not about the five hundred behind them, which
     is what "shown" means once there is more than a screen of it. */
  const total = pages(shown.length, pageSize);
  const at = Math.min(Math.max(page, 1), total);
  const rows = pageOf(shown, at, pageSize);
  const from = shown.length === 0 ? 0 : (at - 1) * pageSize + 1;
  const to = from === 0 ? 0 : from + rows.length - 1;
  // How the tick above the table reads, and how many rules a file would
  // hold. Built-in rules are not counted in either: there is no rule text to
  // carry (`library.canExport`), so they are offered no tick at all.
  const ticks = shownPicks(picked, rows);
  const takeable = rows.some(canExport);
  // Of the ticked rules, the ones this account could really approve or
  // delete. Counted over the whole library and not over `shown`: narrowing
  // the table afterwards does not untick anything, and the bar says how many
  // are ticked, not how many are in front of you.
  const approvable = pickedFor(picked, rules, (rule) => canApprove(me, rule));
  const removable = pickedFor(picked, rules, (rule) => canManage(me, rule));
  // The ticked rules in the library's own order, which is the order the
  // files carry them in.
  const forSheet = pickedRules(picked, rules);
  /* What the spreadsheet over the table would carry, and what it is called.
   *
   * The ticked rules where any are ticked, and otherwise the answer to the
   * question that is on screen - which, with nothing narrowed, is the whole
   * library. That is the order of it: a tick is the most particular thing
   * somebody has said about which rules they mean, and the filters are the
   * next, and neither should need saying twice.
   *
   * The whole library is asked for without naming the rules (`rulesSheetUrl`
   * with no ids). Not a nicety: it is what that endpoint's default is for,
   * it keeps four hundred `ids=` out of a URL that proxies have opinions
   * about, and the server caps a named list at 500 while the library has no
   * ceiling. */
  const sheet = forSheet.length ? forSheet : shown;
  const whole = forSheet.length === 0 && shown.length === rules.length;
  /* Whether a question has been asked. Until one has, the library is not
     shown at all: three hundred rules on arrival are three hundred rules
     nobody asked for, and the one somebody wants is found by asking, not by
     scrolling. */
  const asked = searched;

  /* The field moves between the middle of the resting page and the row
     over the table, so it is carried rather than cut (`./motion`). */
  const library = useRef<HTMLElement>(null);
  useFieldTravel(library, asked);

  /** Turning the page, and landing at the top of it. Without the second
   *  part the table changes under somebody who is at the bottom of it and
   *  they are looking at rows 51-56 of the new page with no way of knowing
   *  the first fifty went past. */
  function goPage(next: number) {
    onPage(next);
    const wrap = body.current?.closest('.rule-grid-wrap');
    if (wrap) wrap.scrollTop = 0;
  }

  /** More or fewer rows to a page, staying with the rules being read. */
  function resize(size: number) {
    onPageSize(size);
    goPage(pageHolding(from, size));
  }

  /** The row menu without a mouse: the Menu key, or Shift+F10 on a keyboard
   *  that has no Menu key. The rows are not focusable - the table is, and it
   *  is the table that holds the selection - so there is nothing for the
   *  browser to aim a menu at, and the selected row is sent the same event a
   *  right-click on it would have sent, at the spot a pointer would be. */
  function menuKey(event: ReactKeyboardEvent<HTMLElement>) {
    if (selected === null) return;
    const row = body.current?.querySelector<HTMLElement>(`[data-rule="${selected}"]`);
    if (!row) return;
    event.preventDefault();
    const box = row.getBoundingClientRect();
    row.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: Math.round(box.left + 24),
        clientY: Math.round(box.top + box.height / 2),
      }),
    );
  }

  /** The arrows walk the table, Home and End jump it: a grid's own keys.
   *  Space ticks the row it has reached, which is the one key the ticks
   *  need - they are deliberately not in the tab order. */
  function keyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) return menuKey(event);
    if (event.key === ' ') {
      const here = rows.find((r) => r.id === selected);
      if (!here || !canExport(here)) return;
      // Before anything else: Space in a scroll container is a page down.
      event.preventDefault();
      return onPicked(togglePick(picked, here.id));
    }
    if (event.key === 'Enter' && selected !== null) {
      event.preventDefault();
      return onOpen(selected);
    }
    const by = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    const go =
      by !== 0
        ? stepped(rows, selected, by)
        : event.key === 'Home'
          ? (rows[0]?.id ?? null)
          : event.key === 'End'
            ? (rows[rows.length - 1]?.id ?? null)
            : null;
    if (go === null) return;
    event.preventDefault();
    // Moving the selection is reading, not opening: the arrows walk the
    // table and Enter is what opens the rule they stopped on.
    onSelect(go);
    body.current?.querySelector<HTMLElement>(`[data-rule="${go}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  return (
    <section ref={library} className={cx('rule-library', !asked && 'is-resting')} aria-label="Rules">
      {/* How the library stands, and the way through it, in one row. Each
          lens owns the two fields that say where a rule is in its life and
          leaves the finder's four alone, so a lens and a search compose
          rather than cancel. */}
      <div className="rule-lenses" role="tablist" aria-label="Which rules">
        {tabs.map((l) => (
          <LensTab
            key={l.id}
            lens={l}
            // Nothing is standing until something has been asked: "All"
            // selected over an empty page would be the page saying it is
            // showing everything while it shows nothing.
            on={asked && l.id === lens}
            /* A lens is a question in one press: it writes the two fields
               it owns into the form and asks it in the same breath, so
               "Needs approval 5" fills the table rather than filling in a
               picker somebody then has to run. */
            onPick={() => onSearch({ ...filters, ...l.patch })}
          />
        ))}
      </div>

      {/* What a rule is about, as against where it is in its life: the search
          and the pickers, on one line that is always there. They were six
          fields behind a "Filters" button, stacked two to a row, which put
          370px of chrome between somebody and the rules on the one screen
          where they had gone looking for a rule. */}
      <RuleFinder
        rules={rules}
        entries={entries}
        filters={filters}
        onFilters={onFilters}
        /* Three pickers and a box, and nothing else. It carried two more -
           the validation type and who wrote the rule - and neither is a
           question anybody arrives with: a library is looked for by where
           a check is filed and by what it is called, and the other two were
           two more controls to read past on the way to the three that
           matter. Both facts are still columns in the table and still
           searched by the box. */
        fields={['module', 'object', 'reach']}
        searchBox={searchBox}
        onSubmit={() => onSearch(filters)}
        onClear={onReset}
        // There is a table to get out of once a question has been asked,
        // even one asked with every field empty ("Show all").
        clearable={searched || undefined}
      >
        {/* The lens row says how many rules there are, in the tab that
            selects them, so at rest this would be the same number twice. */}
        {asked && (
          <span className="rule-finder-count">
            {total > 1 ? `${from}–${to} of ${plural(shown.length, 'rule')}` : plural(shown.length, 'rule')}
          </span>
        )}
        {/* The spreadsheet, over the table it is a spreadsheet of.

            Not in the bar of ticked rules, because it is not a thing done to
            a tickful: it is the tracker - every check somebody has to work
            through, with columns to record what has been tried - and asking
            for it should not start with ticking four hundred boxes. So it
            stands with the filters, which are the other way of saying which
            rules are meant, and it carries whatever they left on screen.

            Said on the button rather than guessed at: the count is the one
            thing somebody needs to know before pressing a link that writes
            a file, and "Export 2 to Excel" beside two ticks is the whole of
            the explanation.

            A link, not a button that fetches: the browser takes it with the
            session cookie and shows its own progress, and a managed browser
            weighs a link somebody pressed differently from an anchor a
            script made, clicked and threw away. */}
        {asked && sheet.length > 0 && (
          <a
            className="btn btn-sm rule-finder-sheet"
            href={whole ? rulesSheetUrl() : rulesSheetUrl(sheet.map((r) => r.id))}
            download={rulesSheetName(sheet.length)}
            rel="noopener"
            title={
              forSheet.length
                ? `The ${plural(forSheet.length, 'picked rule')}, as a spreadsheet with columns to record what has been tested`
                : whole
                  ? 'Every rule in the library, as a spreadsheet with columns to record what has been tested'
                  : `The ${plural(shown.length, 'rule')} this question found, as a spreadsheet with columns to record what has been tested`
            }
          >
            <span aria-hidden="true">▦</span>{' '}
            {forSheet.length ? `Export ${forSheet.length} to Excel` : 'Export to Excel'}
          </a>
        )}
      </RuleFinder>

      {/* The field travels when the question is answered (`./motion`) and
          this goes, so it is kept mounted long enough to go: unmounted on
          the spot it blinked out from under a field that was still moving,
          which made one movement look like two things happening. Under
          reduced motion `MotionConfig` cuts it (`lib/motion`). */}
      <AnimatePresence initial={false}>
        {!asked && (
          /* The page at rest, which is where it opens. It is not empty: the
             lenses above it carry their counts, so what is waiting on
             somebody is on screen before they have typed anything - and the
             one thing a wall of three hundred rules was good for is the one
             thing kept. */
          <m.div
            key="rest"
            className="rule-rest"
            /* It fades, and gives up its height as it goes: fading on the
               spot left the table pushed down by a block nobody could see
               any more, and dropped it 80px the moment React unmounted it.
               Collapsing instead, the table rises into the room the block
               is leaving, which is one movement rather than a wait and a
               jump.

               It does not move otherwise. `reducedMotion="user"` drops a
               transform rather than animating it, so a `y` here put the
               block 6px up the page in one frame and then held it there
               for the rest of the exit - a jump, which is the one thing
               the setting exists to prevent. Opacity is kept under the
               setting because a fade triggers nothing, so this reads the
               same way to everybody; the movement in the moment is the
               field's, and it is enough. */
            style={{ overflow: 'hidden' }}
            exit={{ opacity: 0, height: 0, paddingTop: 0 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          >
            {rules.length > 0 ? (
              <>
                {/* The field above says what it searches. What it does not say
                  is that the SQL is in there too, which is the thing nobody
                  guesses and the thing that makes this page worth searching:
                  so it is handed over as two searches that run, rather than
                  described in a sentence somebody has to take on trust. */}
                <p className="rule-rest-how">
                  The SQL is searched too. Try{' '}
                  <button
                    type="button"
                    className="rule-rest-try"
                    onClick={() => onSearch({ ...NO_FILTERS, search: 'ref_lookup' })}
                  >
                    ref_lookup
                  </button>{' '}
                  or{' '}
                  <button
                    type="button"
                    className="rule-rest-try"
                    onClick={() => onSearch({ ...NO_FILTERS, search: 'whitespace' })}
                  >
                    whitespace
                  </button>
                </p>
                <Button onClick={() => onSearch({ ...NO_FILTERS, ...NO_LIFECYCLE })}>
                  Show all {plural(rules.length, 'rule')}
                </Button>
              </>
            ) : (
              <>
                <p className="rule-rest-how">
                  Nothing in the library yet. The first rule is the first check that runs before a load.
                </p>
                <Button variant="primary" onClick={onNew}>
                  + New rule
                </Button>
              </>
            )}
          </m.div>
        )}
      </AnimatePresence>

      {!asked ? null : shown.length === 0 ? (
        <div className="rule-empty">
          {/* Nothing matched, which is a different thing from nothing being
              there: the way out of a search that found nothing is the search,
              not a new rule. */}
          <EmptyNote
            action={
              rules.length ? (
                <Button onClick={onReset}>Clear search and filters</Button>
              ) : (
                <Button variant="primary" onClick={onNew}>
                  + New rule
                </Button>
              )
            }
          >
            {rules.length ? 'No rule matches that.' : 'No rules yet.'}
          </EmptyNote>
        </div>
      ) : (
        <>
          <div className="rule-grid-wrap">
            <table
              className="rule-grid"
              role="grid"
              aria-label="Rules"
              aria-activedescendant={selected === null ? undefined : `rule-row-${selected}`}
              tabIndex={0}
              onKeyDown={keyDown}
            >
              <thead>
                <tr>
                  <th scope="col" className="rule-col-tick">
                    {/* The tick that picks the lot. "The lot" is what is shown,
                      not the library: a lens and a search are somebody
                      narrowing to the rules they mean, and a tick that
                      quietly reached past them into the other four hundred
                      would be the wrong tick. */}
                    {takeable && (
                      <Checkbox
                        className="rule-pick rule-pick-all"
                        aria-label={ticks.all ? 'Clear the picked rules' : 'Pick every rule shown'}
                        title={ticks.all ? 'Clear the picked rules' : 'Pick every rule shown'}
                        checked={ticks.all}
                        indeterminate={!ticks.all && ticks.some}
                        onChange={(e) => onPicked(pickShown(picked, rows, e.target.checked))}
                      />
                    )}
                  </th>
                  <SortHead by="name" order={order} onOrder={onOrder} className="rule-grid-name">
                    Rule
                  </SortHead>
                  <SortHead by="where" order={order} onOrder={onOrder} className="rule-col-where">
                    Written for
                  </SortHead>
                  <SortHead by="state" order={order} onOrder={onOrder} className="rule-col-state">
                    State
                  </SortHead>
                  <th scope="col" className="rule-col-type">
                    Type
                  </th>
                  <SortHead by="tested" order={order} onOrder={onOrder} className="rule-col-tested">
                    Last tested
                  </SortHead>
                  <SortHead by="usage" order={order} onOrder={onOrder} className="rule-col-usage">
                    Used in
                  </SortHead>
                </tr>
              </thead>
              <tbody ref={body}>
                {rows.map((rule) => (
                  <RuleRow
                    key={rule.id}
                    rule={rule}
                    where={writtenFor(rule, entries)}
                    chosen={rule.id === selected}
                    picked={picked.has(rule.id)}
                    anyPicked={picked.size > 0}
                    onPick={() => onPicked(togglePick(picked, rule.id))}
                    onOpen={() => onOpen(rule.id)}
                    menu={rowMenu(rule, me, actions)}
                    // Back to the table, not to the row: the row is what is
                    // selected, the table is what the arrows are typed into.
                    onMenuClosed={() => (body.current?.closest('table') as HTMLElement | null)?.focus()}
                  />
                ))}
              </tbody>
            </table>
          </div>
          {/* How much of the answer this is, and the way through the rest.
              Outside the table's own scroller, so it is under the page
              rather than at the end of it: a pager somebody has to scroll
              fifty rows to reach is a pager they do not know is there.

              Each half only where it does something: "Page 1 of 1" needs no
              pager, and an answer that fits the smallest page looks the same
              at every size. The size outlives the pager, though - at 200
              rows there may be one page, and the way back to 50 is here. */}
          {shown.length > PAGE_SIZES[0] && (
            <div className="rule-foot">
              <div className="page-size" role="group" aria-label="Rows per page">
                <span>Rows per page</span>
                {PAGE_SIZES.map((n) => (
                  <button
                    type="button"
                    key={n}
                    className={cx('page-size-opt', pageSize === n && 'active')}
                    aria-pressed={pageSize === n}
                    onClick={() => resize(n)}
                  >
                    {n}
                  </button>
                ))}
              </div>
              {total > 1 && (
                <nav className="rule-pager" aria-label="Pages of rules">
                  <Button size="sm" disabled={at <= 1} onClick={() => goPage(at - 1)}>
                    ← Previous
                  </Button>
                  {/* Where in the answer this page is. The range itself is said
                  once, over the table; saying it twice on one screen is one
                  fact pretending to be two. */}
                  <span className="rule-pager-at" role="status">
                    Page {at} of {total}
                  </span>
                  <Button size="sm" disabled={at >= total} onClick={() => goPage(at + 1)}>
                    Next →
                  </Button>
                </nav>
              )}
            </div>
          )}
        </>
      )}

      {/* What is picked, and the three things to do with it. Only while
          something is: a bar that is always there is a bar nobody reads.
          Across the page, so the four of them are one line. */}
      {picked.size > 0 && (
        <div className="rule-picked" role="status">
          <span className="rule-picked-count">{plural(picked.size, 'rule')} picked</span>
          <Button size="sm" onClick={() => onPicked(new Set())}>
            Clear
          </Button>
          <span className="rule-picked-gap" />
          {/* The bundle another console imports. A link rather than a
              question in front of it, because a dialog whose every answer is
              a download is a press to get to a press: the browser takes it
              with the session cookie and shows its own progress, and a
              managed browser weighs a link somebody pressed differently from
              an anchor a script made, clicked and threw away.

              The spreadsheet is not here beside it. It is over the table
              with the filters, because it is not a thing done to a tickful:
              a tracker of some of the library tracks nothing, and asking for
              it should not start with ticking four hundred boxes. It takes
              the ticks into account when there are any, so this bar is not
              the only way to say which rules are meant - it is the way to
              say it when the rules wanted are a handful rather than an
              answer. */}
          <a
            className="btn btn-sm btn-primary"
            href={rulesExportUrl(forSheet.map((r) => r.id))}
            download={rulesExportName(forSheet.length)}
            rel="noopener"
            title="The picked rules as the file another Charlie console imports"
          >
            <span aria-hidden="true">⭳</span> JSON
          </a>
          {/* The same bundle on the clipboard, which is not a third file but
              the other road out for that one. A managed browser can refuse
              downloads outright, and the rules would then be stuck in a
              console whose only way out is a download. */}
          <Button
            size="sm"
            title="The same JSON on the clipboard, for a browser that will not take a download"
            onClick={() => onCopyPicked(forSheet.map((r) => r.id))}
          >
            Copy JSON
          </Button>
          {/* Always here while anything is ticked, and greyed when this
              account cannot do it to any of them: a button that disappeared
              would read as a console that cannot approve rules at all, which
              is what somebody with three approved rules ticked would
              conclude. The title says which of the picked it would act on,
              and why the rest are out. */}
          <PickedAction
            label="Approve"
            count={approvable.length}
            why={
              me.role !== 'admin'
                ? 'Only an administrator can approve rules'
                : approvable.length === 0
                  ? 'None of the picked rules is waiting for approval'
                  : approvable.length === picked.size
                    ? 'Approve the picked rules'
                    : `Of the ${picked.size} picked, ${approvable.length} ${
                        approvable.length === 1 ? 'is' : 'are'
                      } waiting for approval`
            }
            onRun={() => onApprovePicked(approvable)}
          />
          <PickedAction
            label="Delete"
            count={removable.length}
            danger
            why={
              removable.length === 0
                ? 'None of the picked rules is yours to delete'
                : removable.length === picked.size
                  ? 'Delete the picked rules'
                  : `Of the ${picked.size} picked, ${removable.length} ${
                      removable.length === 1 ? 'is' : 'are'
                    } yours to delete`
            }
            onRun={() => onDeletePicked(removable)}
          />
        </div>
      )}
    </section>
  );
}

/** One lens, as a tab: a dot in its own colour, what it counts, and how
 *  many. A count of none is still a tab - it is the answer "none", which on
 *  "Needs approval" is the answer somebody wanted. */
function LensTab({ lens, on, onPick }: { lens: Lens; on: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      title={lens.note}
      className={cx('rule-lens', on && 'is-on', lens.count === 0 && 'is-none')}
      onClick={onPick}
    >
      {lens.tone && <span className={cx('rule-dot', lens.tone)} aria-hidden="true" />}
      {/* The space is real, not the flex gap: a gap is drawn and not read,
          and without it the tab is announced as "Needs approval5". */}
      {lens.label} <span className="rule-lens-n">{lens.count}</span>
    </button>
  );
}

function RuleRow({
  rule,
  where,
  chosen,
  picked,
  anyPicked,
  onPick,
  onOpen,
  menu,
  onMenuClosed,
}: {
  rule: Rule;
  where: string;
  chosen: boolean;
  /** Ticked for export. Nothing to do with being selected: this row may be
   *  ticked while another is the one the arrows are standing on. */
  picked: boolean;
  anyPicked: boolean;
  onPick: () => void;
  onOpen: () => void;
  menu: MenuEntry[];
  onMenuClosed: () => void;
}) {
  const state = STATE[rule.status];
  return (
    /* The row's own menu, on the row rather than on a button in it: the
       table is read down its names, and a row of five controls per rule is
       what the library looked like two designs ago. */
    <ContextMenu label={`${rule.name} — what to do with it`} actions={menu} onClosed={onMenuClosed}>
      <tr
        id={`rule-row-${rule.id}`}
        data-rule={rule.id}
        aria-selected={chosen}
        className={cx('rule-row', chosen && 'is-selected', picked && 'is-picked')}
        onClick={onOpen}
      >
        <td className="rule-col-tick">
          {/* A built-in rule has no text to carry, so it is offered no tick -
              and takes the width of one in nothing, because the column is the
              table's. */}
          {canExport(rule) && (
            <Checkbox
              className={cx('rule-pick', anyPicked && 'is-shown')}
              aria-label={`Pick ${rule.name} to export`}
              checked={picked}
              // Out of the tab order on purpose: four hundred rules would
              // otherwise be four hundred tab stops. The table is the one
              // stop, and Space on the selected row is what ticks it.
              tabIndex={-1}
              onClick={(e) => e.stopPropagation()}
              onChange={onPick}
            />
          )}
        </td>
        <td>
          <div className="rule-row-name">{rule.name}</div>
          <div className="rule-row-desc">{rule.description || 'No description'}</div>
        </td>
        <td className="rule-col-where">
          {where || <span className="dim">Every component</span>}
          {rule.scope === 'common' && <Tag>built in</Tag>}
        </td>
        <td className="rule-col-state">
          {/* Never the colour alone: the dot's own meaning, in the word for
              it, in a column of its own down the table. */}
          <span className={cx('rule-dot', state.tone)} aria-hidden="true" />
          <span className={cx('rule-state', state.tone)}>{state.label}</span>
        </td>
        <td className="rule-col-type">
          {rule.severity === 'warning' ? (
            <span className="rule-sev is-warning">Warning</span>
          ) : (
            <span className="rule-sev">Error</span>
          )}
        </td>
        <td className="rule-col-tested">
          {rule.testedAt ? (
            <span title={`${rule.testedAt}${rule.testedBy ? ` by ${rule.testedBy}` : ''}`}>
              {relTime(rule.testedAt)}
            </span>
          ) : (
            /* The one fact on the row somebody comes looking for, so it is
               the one that is said rather than left blank. */
            <span className="rule-never">Never</span>
          )}
        </td>
        <td className="rule-col-usage">
          {rule.usage > 0 ? plural(rule.usage, 'workspace') : <span className="dim">—</span>}
        </td>
      </tr>
    </ContextMenu>
  );
}
