/* A component's journey, and the one thing the panels inside it cannot do:
 * carry what they are holding across to another component.
 *
 * Every step panel keeps state about the component in front of it - which
 * page of the attributes, which rules are ticked to be added, which dialog
 * is open - and React keeps a component of the same type mounted when only
 * its props change. So picking another component in the tree used to carry
 * all of it across.
 */

import { ToastProvider } from '@charlie/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Me } from '../../api/auth';
import type { BusinessObject, Component, Module, Workspace } from '../../api/core';
import type { ComponentState } from '../../api/journey';
import { Journey } from './Journey';
import { factsFor } from './model';
import { STEPS } from './status';

const MODULE: Module = { id: 1, name: 'Core HR', businessObjects: [] };
const BO: BusinessObject = { id: 5, name: 'Worker', components: [] };
const component = (id: number, name: string): Component => ({
  id,
  name,
  mandatory: true,
  parentId: null,
  workspaceCount: 1,
  ruleCount: 0,
  attributeCount: 3,
  template: null,
});
const A = component(11, 'PersonName');
const B = component(12, 'PersonEmail');

/* The workspace and the catalog behind the Rules step's dialog, which walks
 * the structure this workspace carries rather than the whole catalog. */
const CATALOG: Module[] = [{ ...MODULE, businessObjects: [{ ...BO, components: [A, B] }] }];
const WORKSPACE: Workspace = {
  id: 1,
  name: 'ACME UAT',
  podId: 1,
  componentIds: [A.id, B.id],
  memberIds: [],
  ruleCount: 0,
  rulesByComponent: {},
  dateFormat: '',
  createdAt: '2026-11-01T09:00:00Z',
  storage: null,
};

const ADMIN: Me = { id: 1, username: 'admin', displayName: 'Admin', role: 'admin', theme: null, csrfToken: '' };

/** Nothing attached, nothing available: enough for the Rules step to draw
 *  its empty list and its one button. */
function fakeApi(input: RequestInfo | URL): Promise<Response> {
  const url = String(input);
  // Everything this journey asks for is a list. The dialog that attaches
  // rules walks the workspace's own structure, so it asks for the catalog
  // and the workspace as well.
  const body = url.endsWith('/api/workspaces') ? [WORKSPACE] : url.endsWith('/api/catalog') ? CATALOG : [];
  return Promise.resolve(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }));
}

const RULES_STEP = STEPS.findIndex((s) => s.id === 'rules') + 1;

function show(c: Component) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <Journey
            module={MODULE}
            bo={BO}
            component={c}
            facts={factsFor(c, BO.id, undefined)}
            step={RULES_STEP}
            onStep={() => {}}
            onGoToUpload={() => {}}
            panelProps={{
              workspaceId: 1,
              state: undefined as ComponentState | undefined,
              workbookFile: null,
              workbookStatus: '',
              me: ADMIN,
              onUpload: () => {},
            }}
          />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => vi.stubGlobal('fetch', vi.fn(fakeApi)));
afterEach(() => vi.unstubAllGlobals());

describe('a component’s journey', () => {
  it('starts the step panel fresh when another component is opened', async () => {
    const view = show(A);
    // The step offers it twice - in its header and in its empty list - and
    // either opens the same dialog.
    const add = await screen.findAllByRole('button', { name: '+ Add rules' });
    await userEvent.click(add[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Add rules' });
    // It opens standing on the component whose step it was opened from -
    // the pickers inside it are where it moves from there.
    expect(await screen.findByDisplayValue('PersonName')).toBeInTheDocument();
    expect(dialog).toBeInTheDocument();

    // The tree is clicked: same step, another component.
    view.rerender(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <ToastProvider>
            <Journey
              module={MODULE}
              bo={BO}
              component={B}
              facts={factsFor(B, BO.id, undefined)}
              step={RULES_STEP}
              onStep={() => {}}
              onGoToUpload={() => {}}
              panelProps={{
                workspaceId: 1,
                state: undefined as ComponentState | undefined,
                workbookFile: null,
                workbookStatus: '',
                me: ADMIN,
                onUpload: () => {},
              }}
            />
          </ToastProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );

    // Not renamed to PersonEmail and left open over it: gone.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'PersonEmail' })).toBeInTheDocument();
  });
});
