/* Cloning a rule, from the panel the rule is read in.
 *
 * A rule for one customer's codes becomes a rule for the next one's by being
 * copied: the query is the work. So the offer is made to anybody who can
 * write a rule, on anybody's rule - the approved one somebody else wrote is
 * the one most worth starting from, and a copy touches nothing of it. The
 * one rule there is nothing to copy is the built-in one, which has no single
 * query at all: its SQL is generated per component as it runs.
 */

import { ToastProvider } from '@charlie/ui';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { Me } from '../../api/auth';
import type { ComponentPath, Module, Rule } from '../../api/core';
import { RuleDetails, type RuleActions } from './RuleDetails';

const RULE: Rule = {
  id: 1,
  name: 'Person number required',
  description: 'Person number must always be present',
  scope: 'component',
  kind: '',
  componentId: 10,
  businessObjectId: null,
  moduleId: null,
  sql: 'SELECT line_number FROM "PersonName" WHERE "PersonNumber" IS NULL',
  binds: [],
  severity: 'error',
  includeInDat: false,
  reason: '',
  generatedBy: 'manual',
  status: 'approved',
  authorId: 7,
  authorName: 'priya',
  reviewedBy: 'admin',
  reviewNote: '',
  testedAt: null,
  testedBy: '',
  testedWorkspaceId: null,
  testedWorkspaceName: '',
  usage: 0,
  updatedAt: '2026-11-02T09:00:00Z',
};

const rule = (over: Partial<Rule>): Rule => ({ ...RULE, ...over });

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

const ENTRIES: ComponentPath[] = module_.businessObjects.flatMap((bo) =>
  bo.components.map((component) => ({ module: module_, businessObject: bo, component })),
);

const ME: Me = {
  id: 8,
  username: 'sam',
  displayName: 'Sam',
  role: 'analyst',
  theme: null,
  csrfToken: '',
};

function show(over: Partial<Rule>, me: Me = ME) {
  const actions: RuleActions = {
    onEdit: vi.fn(),
    onClone: vi.fn(),
    onTest: vi.fn(),
    onApprove: vi.fn(),
    onSendBack: vi.fn(),
    onDelete: vi.fn(),
  };
  render(
    <ToastProvider>
      <RuleDetails rule={rule(over)} entries={ENTRIES} me={me} tab="details" onTab={vi.fn()} actions={actions} />
    </ToastProvider>,
  );
  return actions;
}

describe('cloning a rule', () => {
  it('is offered on somebody else’s approved rule, which is the one worth copying', async () => {
    // Nothing here may be edited by this account - it is not the author, and
    // the rule is approved - and copying it is still theirs to do.
    const actions = show({});
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Clone' }));
    expect(actions.onClone).toHaveBeenCalledOnce();
  });

  it('is not offered on a built-in rule, which has no one query to copy', () => {
    show({ scope: 'common', kind: 'required', componentId: null, sql: '' });
    expect(screen.queryByRole('button', { name: 'Clone' })).toBeNull();
  });
});
