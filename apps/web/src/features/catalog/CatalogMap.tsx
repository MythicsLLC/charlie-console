/* The chosen business object drawn as a map: the object at the root and its
 * components branching out of it, a sub-component to the right of the one it
 * sits inside.
 *
 * This is the view that answers "what nests inside what" without anybody
 * counting indents. The arithmetic is `./layout`, which runs without a DOM;
 * everything here is the canvas around it - React Flow for pan, zoom, the
 * minimap and the drag, and a node of our own so a component looks like a
 * component rather than a box with a label.
 *
 * Dragging one component onto another moves it inside that one. The layout is
 * the authority on position, so a node that is dropped anywhere else springs
 * back to where the tree puts it; a drop is a move, never a new position.
 * What a drop cannot do is make a loop - a component inside its own
 * sub-component - so those nodes refuse the drag while it is in the air
 * rather than being refused by the server afterwards.
 *
 * React Flow's attribution is left on. Removing it is `proOptions`, and their
 * terms ask for a Pro subscription before you do.
 */

import { cx } from '@charlie/ui';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  type OnNodeDrag,
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import '@xyflow/react/dist/style.css';

import { hasTemplate, type BusinessObject, type Component } from '../../api/core';
import { plural } from '../../lib/format';
import { componentOf, descendants, layout, NODE_H, NODE_W, type MapShape, type NodeKind } from './layout';

/* A type alias, not an interface: React Flow wants node data assignable to
   Record<string, unknown>, and only an alias carries the index signature. */
type CatalogData = {
  name: string;
  kind: NodeKind;
  ready: boolean;
  mandatory: boolean;
  attributes: number;
  workspaces: number;
  /** Set on the node a dragged component would drop into, while it is in the air. */
  target: boolean;
};

type CatalogNode = Node<CatalogData, 'catalog'>;

/** One component, or the business object everything hangs off. */
function CatalogNodeView({ data, selected }: NodeProps<CatalogNode>) {
  const object = data.kind === 'bo';
  return (
    <div
      className={cx(
        'cat-node',
        object ? 'is-object' : 'is-component',
        selected && 'is-chosen',
        data.target && 'is-target',
        !object && !data.ready && 'is-wait',
      )}
    >
      {/* Edges hang off these. Nothing is wired by hand here - the catalog
          decides what connects to what - so neither end is connectable. */}
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="cat-node-body">
        <span className="cat-node-name">{data.name}</span>
        <span className="cat-node-meta">
          {object ? 'Business object' : data.ready ? plural(data.attributes, 'attribute') : 'Template needed'}
          {!object && data.mandatory && <span className="cat-node-flag">Mandatory</span>}
        </span>
      </div>
      {!object && (
        <span
          className={cx('cat-node-dot', data.ready ? 'is-ok' : 'is-wait')}
          title={data.ready ? 'Ready to use' : 'Template needed'}
        />
      )}
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}

const nodeTypes = { catalog: CatalogNodeView };

const FIT = { padding: 0.14, minZoom: 0.72, maxZoom: 1 };

function say(data: CatalogData, inside: string | null): string {
  if (data.kind === 'bo') return `${data.name}, business object`;
  const where = inside ? `inside ${inside}` : 'at the top level';
  const state = data.ready ? plural(data.attributes, 'attribute') : 'template needed';
  return `${data.name}, component ${where}, ${state}`;
}

/** The map's nodes, as React Flow wants them. Position comes from the layout
 *  and nothing else writes it. */
function toNodes(shape: MapShape, chosen: string | null, target: string | null): CatalogNode[] {
  const nameOf = new Map(shape.nodes.map((n) => [n.id, n.name]));
  return shape.nodes.map((n) => {
    const c = n.component;
    const data: CatalogData = {
      name: n.name,
      kind: n.kind,
      ready: c ? hasTemplate(c) : true,
      mandatory: c?.mandatory ?? false,
      attributes: c?.attributeCount ?? 0,
      workspaces: c?.workspaceCount ?? 0,
      target: n.id === target,
    };
    return {
      id: n.id,
      type: 'catalog' as const,
      position: { x: n.x, y: n.y },
      data,
      selected: n.id === chosen,
      // The business object is where everything hangs from; it does not move.
      draggable: n.kind === 'component',
      width: NODE_W,
      height: NODE_H,
      ariaLabel: say(data, n.parent ? (nameOf.get(n.parent) ?? null) : null),
    };
  });
}

const toEdges = (shape: MapShape): Edge[] =>
  shape.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    type: 'smoothstep',
    animated: false,
  }));

export interface CatalogMapProps {
  bo: BusinessObject;
  /** The node the page has chosen, as `component:103` or `bo:10`. */
  chosen: string | null;
  onChoose: (id: string | null) => void;
  /** Move a component inside another, or to the top level for a null parent. */
  onReparent: (component: Component, parentId: number | null, into: string) => void;
  dark: boolean;
}

export function CatalogMap(props: CatalogMapProps) {
  return (
    <ReactFlowProvider>
      {/* Remounted per business object, so the view fits the new map rather
          than keeping the pan and zoom of the one before it. */}
      <Canvas key={props.bo.id} {...props} />
    </ReactFlowProvider>
  );
}

function Canvas({ bo, chosen, onChoose, onReparent, dark }: CatalogMapProps) {
  const shape = useMemo(() => layout(bo), [bo]);
  const edges = useMemo(() => toEdges(shape), [shape]);
  const [drag, setDrag] = useState<{ id: string; target: string | null } | null>(null);
  const seed = useMemo(() => toNodes(shape, chosen, drag?.target ?? null), [shape, chosen, drag?.target]);
  const [nodes, setNodes, onNodesChange] = useNodesState<CatalogNode>(seed);
  const { getIntersectingNodes } = useReactFlow<CatalogNode>();

  // The layout is the authority. Whenever it changes - a move landed, a
  // template arrived, another object was chosen - the nodes go back to where
  // it puts them, which is also what undoes a drag that moved nothing.
  useEffect(() => setNodes(seed), [seed, setNodes]);

  /** What this node may not be dropped on: itself, and anything already
   *  inside it. Either would ask the catalog to hold a loop. */
  const forbidden = useCallback(
    (id: string) => {
      const out = descendants(shape, id);
      out.add(id);
      return out;
    },
    [shape],
  );

  const onNodeDrag: OnNodeDrag<CatalogNode> = useCallback(
    (_event, node) => {
      const blocked = forbidden(node.id);
      const hit = getIntersectingNodes(node).find((n) => !blocked.has(n.id));
      setDrag((was) =>
        was?.id === node.id && was.target === (hit?.id ?? null) ? was : { id: node.id, target: hit?.id ?? null },
      );
    },
    [forbidden, getIntersectingNodes],
  );

  const onNodeDragStop: OnNodeDrag<CatalogNode> = useCallback(
    (_event, node) => {
      const into = drag?.target ?? null;
      setDrag(null);
      setNodes(toNodes(shape, chosen, null)); // tidy again, whatever happened
      if (!into) return;
      const moving = componentOf(shape, node.id);
      if (!moving) return;
      const parent = componentOf(shape, into);
      const parentId = parent?.id ?? null;
      if (parentId === moving.parentId) return; // dropped where it already is
      onReparent(moving, parentId, parent?.name ?? bo.name);
    },
    [bo.name, chosen, drag, onReparent, setNodes, shape],
  );

  return (
    <div className="cat-canvas">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        onNodeClick={(_e, node) => onChoose(node.id)}
        onPaneClick={() => onChoose(null)}
        colorMode={dark ? 'dark' : 'light'}
        fitView
        /* A floor under the fit. Zooming out far enough to show everything is
           what made the names unreadable; past this the drawing overflows and
           is panned instead, which is what the minimap is for. */
        fitViewOptions={FIT}
        minZoom={0.3}
        maxZoom={1.6}
        nodesConnectable={false}
        edgesFocusable={false}
        panOnScroll
        selectionOnDrag={false}
        proOptions={{ hideAttribution: false }}
        aria-label={`${bo.name} as a map of its components`}
      >
        <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
        <Controls showInteractive={false} />
        <MiniMap
          pannable
          zoomable
          ariaLabel={`Minimap of ${bo.name}`}
          nodeColor={(n) => ((n.data as CatalogData).kind === 'bo' ? '#4b7bec' : dark ? '#3a4a46' : '#c9d4d1')}
        />
      </ReactFlow>
    </div>
  );
}
