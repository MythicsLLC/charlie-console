/* The HDL structure pane of an opened workspace (§B4 "HDL structure tree"):
 * modules > business objects > components, each component with a progress
 * ring, each business object with its mandatory-validated count. Folds to a
 * slim rail. Only the selected module and business object are expanded. */

import { cx, IconButton, PodChip } from '@charlie/ui';
import { useState } from 'react';
import { Link } from 'react-router';

import type { Component, Pod, Workspace } from '../../api/core';
import type { Journey } from '../../api/journey';
import { cssVar } from '../../lib/css';
import { childrenOf, factsFor, stateOf, topLevel, type TreeModule } from './model';
import { progress } from './status';

const TREE_KEY = 'charlie-tree-collapsed';

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(TREE_KEY) === '1';
  } catch {
    return false;
  }
}

export interface Selection {
  boId: number | null;
  componentId: number | null;
}

export function TreePane({
  workspace,
  pod,
  tree,
  journey,
  selection,
  admin,
  onPickBo,
  onPickComponent,
  onEditStructure,
}: {
  workspace: Workspace;
  pod: Pod | undefined;
  tree: TreeModule[];
  journey: Journey | undefined;
  selection: Selection;
  admin: boolean;
  onPickBo: (boId: number) => void;
  onPickComponent: (componentId: number) => void;
  onEditStructure: () => void;
}) {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [closedNodes, setClosedNodes] = useState<Set<number>>(new Set());
  const selectedModule = tree.find((m) => m.bos.some((b) => b.bo.id === selection.boId))?.module.id ?? null;
  const [openModule, setOpenModule] = useState<number | null>(selectedModule);
  const shownModule = openModule ?? selectedModule;

  function toggleCollapsed() {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(TREE_KEY, next ? '1' : '0');
    } catch {
      /* per-page only */
    }
  }

  if (collapsed) {
    return (
      <aside className="tree-panel is-collapsed" aria-label="HDL structure">
        <IconButton
          className="icon-btn-sm tree-toggle"
          label="Show HDL structure"
          aria-expanded={false}
          onClick={toggleCollapsed}
        >
          »
        </IconButton>
        <span className="tree-rail-label">HDL structure</span>
      </aside>
    );
  }

  function componentNode(components: Component[], c: Component, boId: number) {
    const active = selection.componentId === c.id;
    const kids = childrenOf(components, c);
    const open = !closedNodes.has(c.id);
    const { done, total } = progress(factsFor(c, boId, journey));
    const validated = !!stateOf(journey, c.id)?.validatedAt;
    return (
      <div key={c.id}>
        <div
          className={cx('tree-node', active && 'active')}
          role="treeitem"
          aria-selected={active}
          tabIndex={0}
          onClick={() => onPickComponent(c.id)}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onPickComponent(c.id))}
        >
          {kids.length ? (
            <span
              className="tree-caret tree-caret-btn"
              role="button"
              aria-expanded={open}
              aria-label={`${open ? 'Collapse' : 'Expand'} ${c.name}`}
              onClick={(e) => {
                e.stopPropagation();
                const next = new Set(closedNodes);
                if (next.has(c.id)) next.delete(c.id);
                else next.add(c.id);
                setClosedNodes(next);
              }}
            >
              {open ? '⌄' : '›'}
            </span>
          ) : (
            <span className="tree-caret" aria-hidden="true" />
          )}
          <span className="tree-node-label">{c.name}</span>
          {c.mandatory && (
            <span
              className={cx('tree-req-mark', validated && 'is-done')}
              title={`Mandatory component${validated ? ' — validated' : ' — not validated yet'}`}
            >
              *
            </span>
          )}
          <span
            className="jr-ring"
            style={cssVar('--p', Math.round((done / total) * 100))}
            title={`${done} of ${total} steps done`}
            aria-label={`${done} of ${total} steps done`}
          />
        </div>
        {kids.length > 0 && open && (
          <div className="tree-indent">{kids.map((k) => componentNode(components, k, boId))}</div>
        )}
      </div>
    );
  }

  return (
    <aside className="tree-panel" aria-label="HDL structure">
      <IconButton
        className="icon-btn-sm tree-toggle"
        label="Hide HDL structure"
        aria-expanded
        onClick={toggleCollapsed}
      >
        «
      </IconButton>
      <div className="tree-context">{workspace.name}</div>
      <div className="tree-pod">
        {pod ? <PodChip>{pod.name}</PodChip> : <span className="pod-chip dim">unassigned</span>}
        <span>{pod?.env ?? ''}</span>
      </div>
      <Link className="tree-switch" to="/workspaces">
        ‹ All workspaces
      </Link>
      <div className="tree-head">
        HDL structure{' '}
        {admin && (
          <button type="button" className="tree-edit" onClick={onEditStructure}>
            edit
          </button>
        )}
      </div>
      <div role="tree" aria-label={`${workspace.name} HDL structure`}>
        {tree.map(({ module, bos }) => {
          const moduleOpen = shownModule === module.id;
          return (
            <div key={module.id}>
              <div
                className="tree-node"
                role="treeitem"
                aria-expanded={moduleOpen}
                tabIndex={0}
                onClick={() => setOpenModule(moduleOpen ? -1 : module.id)}
                onKeyDown={(e) =>
                  (e.key === 'Enter' || e.key === ' ') &&
                  (e.preventDefault(), setOpenModule(moduleOpen ? -1 : module.id))
                }
              >
                <span className="tree-caret">{moduleOpen ? '⌄' : '›'}</span>
                <b>{module.name}</b>
              </div>
              {moduleOpen && (
                <div className="tree-indent">
                  {bos.map(({ bo, components }) => {
                    const boOpen = selection.boId === bo.id;
                    const boActive = boOpen && selection.componentId === null;
                    const mandatory = components.filter((c) => c.mandatory);
                    const validated = mandatory.filter((c) => stateOf(journey, c.id)?.validatedAt).length;
                    return (
                      <div key={bo.id}>
                        <div
                          className={cx('tree-node', boActive && 'active')}
                          role="treeitem"
                          aria-selected={boActive}
                          aria-expanded={boOpen}
                          tabIndex={0}
                          title={`Open ${bo.name}: .dat files and cloud upload`}
                          onClick={() => onPickBo(bo.id)}
                          onKeyDown={(e) =>
                            (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onPickBo(bo.id))
                          }
                        >
                          <span className="tree-caret">{boOpen ? '⌄' : '›'}</span>
                          <b className="tree-node-label">{bo.name}</b>
                          <span
                            className={cx(
                              'tree-bo-progress',
                              mandatory.length > 0 && validated === mandatory.length && 'is-ready',
                            )}
                            title={`${validated} of ${mandatory.length} mandatory components validated (for reference only — doesn't block cloud upload)`}
                          >
                            {validated}/{mandatory.length}
                          </span>
                        </div>
                        {boOpen && (
                          <div className="tree-indent">
                            {topLevel(components).map((c) => componentNode(components, c, bo.id))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
