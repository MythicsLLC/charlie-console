/* The HDL structure pane of an opened workspace (§B4 "HDL structure tree"):
 * modules > business objects > components, each component with a progress
 * ring, each business object with its mandatory-validated count. Folds to a
 * slim rail that opens again on hover.
 *
 * Its width is dragged by the edge it shares with the journey, by a grip
 * sitting on it, because a deep tree of Oracle's own names does not fit 250px
 * and the names are what the pane is for. Where it is left is remembered in
 * this browser, the way the fold already is.
 *
 * It is a tree to the keyboard as well as to the eye: one tab stop, the
 * arrows walking what is on screen, Left and Right shutting and opening.
 * Every node used to be its own tab stop, so reaching the journey past a
 * workspace of forty components meant forty presses, and the carets that
 * open a node answered the pointer alone - a span wearing `role="button"`,
 * which a keyboard cannot press at all. What is on screen and what the
 * arrows walk are one list now (`treeNodes`), so a key cannot land where
 * nothing is drawn.
 */

import { cx, IconButton, PodChip } from '@charlie/ui';
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router';

import type { Component, Pod, Workspace } from '../../api/core';
import type { Journey } from '../../api/journey';
import { cssVar } from '../../lib/css';
import { RailDock } from '../../lib/RailDock';
import { usePane } from '../../lib/usePane';
import { factsFor, stateOf, type TreeModule } from './model';
import { progress } from './status';
import { boKey, componentKey, flatten, nodesOf, walk, type Node } from './treeNodes';

/** Where this pane's width and fold are remembered, and how far it may be
 *  dragged. The floor keeps a component's name and its ring on one line; the
 *  ceiling leaves the journey the larger half of a 1100px screen. */
const KEYS = { collapsed: 'charlie-tree-collapsed', width: 'charlie-tree-width' };
const WIDTH = { min: 190, max: 520, start: 250 };

/** No module open at all, as against "whichever one holds the selection". */
const NONE = -1;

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
  // Folded, dragged and remembered by the same thing the Rule Library's list
  // is (`lib/usePane`), and folded to the same rail (`lib/RailDock`), so the
  // two panes cannot drift apart.
  const pane = usePane(KEYS, WIDTH);
  const [peeking, setPeeking] = useState(false);
  const peek = pane.collapsed && peeking;
  const body = useRef<HTMLDivElement>(null);

  const [shut, setShut] = useState<Set<number>>(new Set());
  const selectedModule = tree.find((m) => m.bos.some((b) => b.bo.id === selection.boId))?.module.id ?? null;
  const [openModule, setOpenModule] = useState<number | null>(null);
  // A module somebody shut stays shut - until the selection moves into
  // another one, which is the page saying where it is now. Without this, a
  // module shut by hand swallowed every later selection: the tree stayed
  // closed over whatever had just been opened beside it.
  const [sawSelected, setSawSelected] = useState(selectedModule);
  if (selectedModule !== sawSelected) {
    setSawSelected(selectedModule);
    setOpenModule(null);
  }
  const shownModule = openModule ?? selectedModule;

  const nodes = nodesOf(tree, { module: shownModule, bo: selection.boId, shut });
  const rows = flatten(nodes);
  // The tree's one tab stop. It follows the selection while nobody has
  // reached for the keyboard, so tabbing in lands on where the page already
  // is rather than at the top of a workspace of forty components.
  const selectedKey = selection.componentId
    ? componentKey(selection.componentId)
    : selection.boId
      ? boKey(selection.boId)
      : null;
  const [walked, setWalked] = useState<string | null>(null);
  const here =
    (walked && rows.some((row) => row.key === walked) ? walked : null) ?? selectedKey ?? rows[0]?.key ?? null;

  const focus = (key: string) => {
    setWalked(key);
    // After the browser has drawn whatever the key opened.
    requestAnimationFrame(() => body.current?.querySelector<HTMLElement>(`[data-node="${key}"]`)?.focus());
  };

  const toggleShut = (id: number, close: boolean) => {
    const next = new Set(shut);
    if (close) next.add(id);
    else next.delete(id);
    setShut(next);
  };

  /** What a node does when it is chosen, by pointer or by Enter. */
  function choose(node: Node) {
    if (node.item.kind === 'module') {
      setOpenModule(node.expanded ? NONE : node.item.module.id);
      return;
    }
    if (node.item.kind === 'bo') {
      onPickBo(node.item.bo.id);
      return;
    }
    onPickComponent(node.item.component.id);
  }

  /** Opening and shutting, which for a module and a business object is the
   *  same thing as choosing it: what they hold is what they are for. */
  function setOpen(node: Node, open: boolean) {
    if (node.item.kind === 'component') {
      toggleShut(node.item.component.id, !open);
      return;
    }
    if (node.item.kind === 'module') {
      setOpenModule(open ? node.item.module.id : NONE);
      return;
    }
    if (open) onPickBo(node.item.bo.id);
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const node = rows.find((row) => row.key === here);
    if (event.key === 'Enter' || event.key === ' ') {
      if (!node) return;
      event.preventDefault();
      choose(node);
      return;
    }
    const move = walk(rows, here, event.key);
    if (!move) return;
    event.preventDefault();
    if (move.to) focus(move.to);
    if (move.open || move.shut) {
      const at = rows.find((row) => row.key === (move.open ?? move.shut));
      if (at) setOpen(at, !!move.open);
    }
  }

  function componentNode(c: Component, boId: number): ReactNode {
    const { done, total } = progress(factsFor(c, boId, journey));
    const validated = !!stateOf(journey, c.id)?.validatedAt;
    return (
      <>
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
          style={cssVar('--p', total ? Math.round((done / total) * 100) : 0)}
          title={`${done} of ${total} steps done`}
          aria-label={`${done} of ${total} steps done`}
        />
      </>
    );
  }

  function row(node: Node): ReactNode {
    const { item } = node;
    const active =
      item.kind === 'component'
        ? selection.componentId === item.component.id
        : item.kind === 'bo'
          ? selection.boId === item.bo.id && selection.componentId === null
          : false;
    let inside: ReactNode;
    let title: string | undefined;
    if (item.kind === 'module') {
      inside = <b>{item.module.name}</b>;
    } else if (item.kind === 'bo') {
      const mandatory = item.components.filter((c) => c.mandatory);
      const validated = mandatory.filter((c) => stateOf(journey, c.id)?.validatedAt).length;
      title = `Open ${item.bo.name}: .dat files and cloud upload`;
      inside = (
        <>
          <b className="tree-node-label">{item.bo.name}</b>
          <span
            className={cx('tree-bo-progress', mandatory.length > 0 && validated === mandatory.length && 'is-ready')}
            title={`${validated} of ${mandatory.length} mandatory components validated (for reference only — doesn't block cloud upload)`}
          >
            {validated}/{mandatory.length}
          </span>
        </>
      );
    } else {
      inside = componentNode(item.component, item.boId);
    }

    return (
      <div key={node.key}>
        <div
          className={cx('tree-node', active && 'active')}
          role="treeitem"
          data-node={node.key}
          aria-selected={item.kind === 'module' ? undefined : active}
          aria-expanded={node.expandable ? node.expanded : undefined}
          aria-level={node.level}
          // One tab stop for the whole tree: the arrows do the walking.
          tabIndex={node.key === here ? 0 : -1}
          title={title}
          onFocus={() => setWalked(node.key)}
          onClick={() => choose(node)}
        >
          {node.expandable ? (
            // A real button, so the keyboard can press it. It was a span
            // wearing `role="button"` with a click handler and nothing else.
            <button
              type="button"
              className="tree-caret tree-caret-btn"
              aria-label={`${node.expanded ? 'Collapse' : 'Expand'} ${name(node)}`}
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation();
                setOpen(node, !node.expanded);
              }}
            >
              {node.expanded ? '⌄' : '›'}
            </button>
          ) : (
            <span className="tree-caret" aria-hidden="true" />
          )}
          {inside}
        </div>
        {node.children.length > 0 && (
          <div className="tree-indent" role="group">
            {node.children.map(row)}
          </div>
        )}
      </div>
    );
  }

  const panel = (
    <aside
      className={cx('tree-panel', peek && 'is-peek')}
      aria-label="HDL structure"
      style={cssVar('--tree-w', `${pane.width}px`)}
    >
      {/* A peek is drawn over the page, so there is no shared edge to pull:
          the handle belongs to a pane that is really open beside something. */}
      {!peek && (
        <div
          className={cx('tree-resize', pane.dragging && 'is-dragging')}
          aria-label="Resize HDL structure"
          title="Drag to resize · double-click to reset"
          {...pane.handle}
        >
          {/* The grip is what makes the edge look draggable. It is inert to
              the pointer, so the press lands on the separator around it. */}
          <span className="tree-resize-grip" aria-hidden="true" />
        </div>
      )}
      <IconButton
        className="icon-btn-sm tree-toggle"
        label={peek ? 'Keep HDL structure open' : 'Hide HDL structure'}
        aria-expanded={!pane.collapsed}
        onClick={() => {
          setPeeking(false);
          pane.toggle();
        }}
      >
        {peek ? '»' : '«'}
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
      <div role="tree" aria-label={`${workspace.name} HDL structure`} ref={body} onKeyDown={keyDown}>
        {nodes.map(row)}
      </div>
    </aside>
  );

  if (!pane.collapsed) return panel;

  return (
    <RailDock
      className="tree-dock"
      label="Show HDL structure"
      rail="HDL structure"
      peeking={peeking}
      onPeeking={setPeeking}
      onPin={pane.toggle}
    >
      {peeking && panel}
    </RailDock>
  );
}

/** What a node is called, for the label on the thing that opens it. */
function name(node: Node): string {
  return node.item.kind === 'module'
    ? node.item.module.name
    : node.item.kind === 'bo'
      ? node.item.bo.name
      : node.item.component.name;
}
