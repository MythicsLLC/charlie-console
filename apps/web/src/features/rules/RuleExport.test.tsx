/* The question asked on the way out: which file.
 *
 * There are two, for two readers - a spreadsheet somebody works through and
 * records against, and the bundle another console reads back in - and they
 * used to be two buttons side by side with the difference written nowhere.
 * What these cover is that each answer asks the server for its own file, and
 * that the one file which cannot carry every rule says so: a built-in rule
 * is generated per component and has no text, so the bundle leaves it out
 * and the row says how many it left.
 */

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Rule } from '../../api/core';
import { RuleExport } from './RuleExport';

const rule = (id: number, over: Partial<Rule> = {}): Rule =>
  ({
    id,
    name: `Rule ${id}`,
    description: '',
    scope: 'component',
    kind: '',
    componentId: 1,
    businessObjectId: null,
    moduleId: null,
    sql: 'SELECT 1',
    binds: [],
    severity: 'error',
    includeInDat: false,
    reason: '',
    generatedBy: 'manual',
    status: 'approved',
    authorId: 7,
    authorName: 'priya',
    reviewedBy: '',
    reviewNote: '',
    testedAt: null,
    testedBy: '',
    testedWorkspaceId: null,
    testedWorkspaceName: '',
    usage: 0,
    updatedAt: '2026-11-02T09:00:00Z',
    ...over,
  }) as Rule;

/** Where the browser was sent, and what the file was to be called. The
 *  download is an anchor the page makes, clicks and throws away. */
let taken: Array<{ href: string; name: string }> = [];

beforeEach(() => {
  taken = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    taken.push({ href: this.getAttribute('href') ?? '', name: this.getAttribute('download') ?? '' });
  });
});
afterEach(() => vi.restoreAllMocks());

const show = (rules: Rule[], props: Partial<Parameters<typeof RuleExport>[0]> = {}) => {
  const onClose = vi.fn();
  const onCopy = vi.fn();
  render(<RuleExport rules={rules} onCopy={onCopy} onClose={onClose} {...props} />);
  return { onClose, onCopy };
};

it('asks which file, and names the rules it is about', () => {
  show([rule(1), rule(2)]);
  expect(screen.getByRole('dialog', { name: 'Export 2 rules' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Excel/ })).toBeEnabled();
  expect(screen.getByRole('button', { name: /JSON \(\.json\)/ })).toBeEnabled();
});

it('takes the spreadsheet for the rules it was given', async () => {
  const { onClose } = show([rule(4), rule(9)]);
  await userEvent.click(screen.getByRole('button', { name: /Excel/ }));
  expect(taken[0]?.href).toContain('/api/rules/export.xlsx?ids=4&ids=9');
  expect(taken[0]?.name).toMatch(/^charlie-rules-2-\d{4}-\d{2}-\d{2}\.xlsx$/);
  expect(onClose).toHaveBeenCalled();
});

it('asks for the whole library by naming no rule at all', async () => {
  // A tracker is of every rule there is, so the sheet is asked for without
  // ids rather than with four hundred of them.
  show([rule(4), rule(9)], { whole: true });
  await userEvent.click(screen.getByRole('button', { name: /Excel/ }));
  expect(taken[0]?.href).toMatch(/\/api\/rules\/export\.xlsx$/);
});

it('takes the bundle for the same rules', async () => {
  show([rule(4), rule(9)]);
  await userEvent.click(screen.getByRole('button', { name: /JSON \(\.json\)/ }));
  expect(taken[0]?.href).toContain('/api/rules/export?ids=4&ids=9');
  expect(taken[0]?.name).toMatch(/\.json$/);
});

it('leaves the built-in rules out of the bundle, and says how many', async () => {
  // They are generated for each component from its own shape, so there is
  // no rule text to carry and the server refuses a file that names one.
  show([rule(4), rule(5, { scope: 'common' }), rule(6, { scope: 'common' })]);
  expect(screen.getByText(/2 built-in rules left out/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: /JSON \(\.json\)/ }));
  expect(taken[0]?.href).toBe('/api/rules/export?ids=4');
  expect(taken[0]?.name).toMatch(/^charlie-rules-1-/);
});

it('refuses the bundle when every rule is built in, and says why', async () => {
  show([rule(5, { scope: 'common' })]);
  const json = screen.getByRole('button', { name: /JSON \(\.json\)/ });
  expect(json).toBeDisabled();
  // Said on both of the roads out that cannot be taken, in place of the
  // sentence each would have carried.
  expect(screen.getAllByText(/This rule is built in/)).toHaveLength(2);
  expect(screen.getByRole('button', { name: /Copy the JSON/ })).toBeDisabled();
  // The spreadsheet still has a row for it: a built-in rule runs, and
  // whoever is working through the library has it to work through.
  expect(screen.getByRole('button', { name: /Excel/ })).toBeEnabled();
});

it('offers the bundle on the clipboard, for a browser that refuses downloads', async () => {
  const { onCopy, onClose } = show([rule(4), rule(5, { scope: 'common' })]);
  await userEvent.click(screen.getByRole('button', { name: /Copy the JSON/ }));
  expect(onCopy).toHaveBeenCalledWith([4]);
  expect(onClose).toHaveBeenCalled();
});
