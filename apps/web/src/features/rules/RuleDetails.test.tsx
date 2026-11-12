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

/* What an administrator can say about a rule, and when.
 *
 * Two answers - approve it, or send it back with a note - and both of them
 * belong on anything not already approved. The panel used to offer them only
 * on a rule awaiting approval, so an administrator reading a draft, their own
 * included, was offered neither until somebody had run a test from here. The
 * test a draft needs is run when it is approved, not demanded before the
 * buttons appear. */
describe('approving, as an administrator', () => {
  const ADMIN: Me = { ...ME, username: 'admin', role: 'admin' };

  it.each(['draft', 'configured'] as const)('is offered on a %s rule', async (status) => {
    const actions = show({ status }, ADMIN);
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(actions.onApprove).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: 'Send back' }));
    expect(actions.onSendBack).toHaveBeenCalledOnce();
  });

  it('is not offered on a rule already approved, which is running', () => {
    show({ status: 'approved' }, ADMIN);
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send back' })).toBeNull();
  });

  it('is nobody else’s to say, whatever the rule’s standing', () => {
    show({ status: 'configured' });
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send back' })).toBeNull();
  });
});
