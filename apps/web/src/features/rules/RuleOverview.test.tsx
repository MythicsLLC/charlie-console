/* The page the library opens on. What matters is that it opens on itself
 * rather than on a rule, that every number on it is a way into the list, and
 * that a name on it opens that rule. */

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { Me } from '../../api/auth';
import type { ComponentPath, Module, Rule } from '../../api/core';
import { RuleOverview } from './RuleOverview';

const BASE: Rule = {
  id: 1,
  name: 'Person number required',
  description: 'Person number must always be present',
  scope: 'component',
  kind: '',
  componentId: 10,
  businessObjectId: null,
  moduleId: null,
  sql: 'SELECT 1',
  binds: [],
  severity: 'error',
  includeInDat: false,
  reason: '{person_number} is missing',
  generatedBy: 'manual',
  status: 'approved',
  authorId: 7,
  authorName: 'priya',
  reviewedBy: 'admin',
  reviewNote: '',
  testedAt: '2026-10-01T09:00:00Z',
  testedBy: 'priya',
  testedWorkspaceId: 3,
  testedWorkspaceName: 'Acme UAT',
  usage: 2,
  updatedAt: '2026-10-01T09:00:00Z',
};

const rule = (over: Partial<Rule>): Rule => ({ ...BASE, ...over });

const module_: Module = {
  id: 1,
  name: 'Core HR',
  businessObjects: [
    {
      id: 5,
      name: 'Worker',
      components: [
        {
          id: 10,
          name: 'PersonName',
          mandatory: true,
          parentId: null,
          workspaceCount: 1,
          ruleCount: 1,
          attributeCount: 4,
          template: null,
        },
      ],
    },
  ],
};
const bo = module_.businessObjects[0]!;
const ENTRIES: ComponentPath[] = bo.components.map((component) => ({ module: module_, businessObject: bo, component }));

const ME: Me = { id: 7, username: 'priya', displayName: 'Priya', role: 'admin', theme: null, csrfToken: '' };

const LIBRARY: Rule[] = [
  BASE,
  rule({ id: 2, name: 'Email looks like an address', status: 'configured' }),
  rule({ id: 3, name: 'Nickname is odd', status: 'draft', testedAt: null, updatedAt: '2026-10-09T09:00:00Z' }),
];

function panel(rules: Rule[] = LIBRARY, me: Me = ME) {
  const onNarrow = vi.fn();
  const onSelect = vi.fn();
  const onNew = vi.fn();
  render(
    <RuleOverview rules={rules} entries={ENTRIES} me={me} onNarrow={onNarrow} onSelect={onSelect} onNew={onNew} />,
  );
  return { onNarrow, onSelect, onNew };
}

describe('the library’s landing page', () => {
  it('says what is in the library instead of showing one rule’s SQL', () => {
    panel();
    expect(screen.getByRole('region', { name: 'Rule library overview' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /3 rules in the library/ })).toBeInTheDocument();
    // Nothing of a rule's own: no SQL, no tabs, no approve button.
    expect(screen.queryByText('SELECT 1')).not.toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });

  it('leaves "+ New rule" to the page header, rather than offering a second', () => {
    panel();
    expect(screen.queryByRole('button', { name: '+ New rule' })).not.toBeInTheDocument();
  });

  it('narrows the list to what a count counted', async () => {
    const { onNarrow } = panel();
    await userEvent.click(screen.getByRole('button', { name: /1 awaiting approval/i }));
    expect(onNarrow).toHaveBeenCalledWith(expect.objectContaining({ status: 'configured' }));
  });

  it('does not offer a count of none as a way into an empty list', () => {
    panel([BASE]);
    expect(screen.getByText(/awaiting approval/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /awaiting approval/i })).not.toBeInTheDocument();
  });

  it('asks an administrator to clear the approval queue', async () => {
    const { onNarrow } = panel();
    await userEvent.click(screen.getByRole('button', { name: /Waiting on you to approve/ }));
    expect(onNarrow).toHaveBeenCalledWith(expect.objectContaining({ status: 'configured' }));
  });

  it('opens a rule from the names it lists', async () => {
    const { onSelect } = panel();
    await userEvent.click(screen.getByRole('button', { name: /Nickname is odd/ }));
    expect(onSelect).toHaveBeenCalledWith(3);
  });

  it('offers to write the first one when the library is empty', async () => {
    const { onNew } = panel([]);
    await userEvent.click(screen.getByRole('button', { name: '+ New rule' }));
    expect(onNew).toHaveBeenCalled();
  });
});
