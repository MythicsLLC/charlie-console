/* The chosen business object drawn as a map: the object at the root and its
 * components branching out of it, a sub-component to the right of the one it
 * sits inside.
 *
 * This is the view that answers "what nests inside what" without anybody
 * counting indents. The arithmetic is `./layout`, which runs without a DOM;
 * everything here is the canvas around it - React Flow for pan, zoom, the
 * minimap and the gestures, and a node of our own so a component looks like a
 * component rather than a box with a label.
 *
 * An edge *is* the nesting, so drawing one is how nesting is changed. Three
 * gestures say the same thing:
 *
 *   drag a node onto another      it goes inside that one
 *   draw an edge between two      the same, from the handles
 *   drag an edge's end elsewhere  the nesting moves with it
 *   select an edge and delete it  the component leaves its parent
 *
 * All four end at one `onReparent`. The layout is the authority on position,
 * so a node dropped anywhere else springs back: a drop is a move, never a new
 * position. What none of them can do is make a loop - a component inside its
 * own sub-component - so those targets refuse the gesture while it is in the
 * air rather than being refused by the server afterwards.
 *
 * Choosing a node lights the chain it hangs from and fades the rest, so where
 * something sits is answered by the drawing and not only by the trail above
 * the inspector.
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
  type Connection,
  type Edge,
  type IsValidConnection,
  type Node,
  type NodeProps,
  type OnNodeDrag,
  type OnReconnect,
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import '@xyflow/react/dist/style.css';

import { hasTemplate, type BusinessObject, type Component } from '../../api/core';
import { plural } from '../../lib/format';
import { ancestors, componentOf, descendants, layout, NODE_H, NODE_W, type MapShape, type NodeKind } from './layout';

/* A type alias, not an interface: React Flow wants node data assignable to
   Record<string, unknown>, and only an alias carries the index signature. */
type CatalogData = {
  name: string;
  kind: NodeKind;
  ready: boolean;
  mandatory: boolean;
  attributes: number;
  /** Set on the node a dragged component would drop into, while it is in the air. */
  target: boolean;
  /** On the chain from the root to whatever is chosen. */
  lit: boolean;
  /** Something is chosen and this is not on its chain. */
  faded: boolean;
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
        data.lit && !selected && 'is-lit',
        data.faded && 'is-faded',
        !object && !data.ready && 'is-wait',
      )}
    >
      {/* The edges hang off these, and drawing one is how a component is
          moved inside another - so they are controls, not just anchors. The
          root takes no parent, so it has no left-hand one. */}
      {!object && <Handle type="target" position={Position.Left} title={`Nest ${data.name} under…`} />}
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
      <Handle type="source" position={Position.Right} title={`Put something inside ${data.name}`} />
    </div>
  );
}

const nodeTypes = { catalog: CatalogNodeView };

/* A floor under the fit. Zooming out far enough to show everything is what
   made the names unreadable; past this the drawing overflows and is panned
   instead, which is what the minimap is for. */
const FIT = { padding: 0.14, minZoom: 0.72, maxZoom: 1 };

function say(data: CatalogData, inside: string | null): string {
  if (data.kind === 'bo') return `${data.name}, business object`;
  const where = inside ? `inside ${inside}` : 'at the top level';
  const state = data.ready ? plural(data.attributes, 'attribute') : 'template needed';
  return `${data.name}, component ${where}, ${state}`;
}

/** The map's nodes, as React Flow wants them. Position comes from the layout
 *  and nothing else writes it. */
function toNodes(shape: MapShape, chosen: string | null, target: string | null, lit: Set<string>): CatalogNode[] {
  const nameOf = new Map(shape.nodes.map((n) => [n.id, n.name]));
  return shape.nodes.map((n) => {
    const c = n.component;
    const data: CatalogData = {
      name: n.name,
      kind: n.kind,
      ready: c ? hasTemplate(c) : true,
      mandatory: c?.mandatory ?? false,
      attributes: c?.attributeCount ?? 0,
      target: n.id === target,
      lit: lit.has(n.id),
      faded: lit.size > 0 && !lit.has(n.id),
    };
    return {
      id: n.id,
      type: 'catalog' as const,
      position: { x: n.x, y: n.y },
      data,
      selected: n.id === chosen,
      // The business object is where everything hangs from; it does not move.
      draggable: n.kind === 'component',
      deletable: false,
      width: NODE_W,
      height: NODE_H,
      ariaLabel: say(data, n.parent ? (nameOf.get(n.parent) ?? null) : null),
    };
  });
}

const toEdges = (shape: MapShape, lit: Set<string>): Edge[] =>
  shape.edges.map((e) => {
    const on = lit.has(e.source) && lit.has(e.target);
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      type: 'smoothstep',
      reconnectable: true,
      className: cx(on && 'is-lit', lit.size > 0 && !on && 'is-faded'),
      ariaLabel: `${e.target.replace('component:', '')} inside ${e.source.replace(/^(bo|component):/, '')}`,
    };
  });

export interface CatalogMapProps {
  bo: BusinessObject;
  /** The node the page has chosen, as `component:103` or `bo:10`. */
  chosen: string | null;
  onChoose: (id: string | null) => void;
  /** Move a component inside another, or to the top level for a null parent. */
  onReparent: (moving: Component, parentId: number | null, into: string) => void;
  /** Something the gesture would not allow, said out loud. */
  onRefuse: (why: string) => void;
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

function Canvas({ bo, chosen, onChoose, onReparent, onRefuse, dark }: CatalogMapProps) {
  const shape = useMemo(() => layout(bo), [bo]);
  const lit = useMemo(() => (chosen ? ancestors(shape, chosen) : new Set<string>()), [shape, chosen]);
  const edges = useMemo(() => toEdges(shape, lit), [shape, lit]);
  const [drag, setDrag] = useState<{ id: string; target: string | null } | null>(null);
  const seed = useMemo(() => toNodes(shape, chosen, drag?.target ?? null, lit), [shape, chosen, drag?.target, lit]);
  const [nodes, setNodes, onNodesChange] = useNodesState<CatalogNode>(seed);
  const { getIntersectingNodes } = useReactFlow<CatalogNode>();

  // The layout is the authority. Whenever it changes - a move landed, a
  // template arrived, another object was chosen - the nodes go back to where
  // it puts them, which is also what undoes a drag that moved nothing.
  useEffect(() => setNodes(seed), [seed, setNodes]);

  /** What this node may not go inside: itself, and anything already inside
   *  it. Either would ask the catalog to hold a loop. */
  const forbidden = useCallback(
    (id: string) => {
      const out = descendants(shape, id);
      out.add(id);
      return out;
    },
    [shape],
  );

  /** The one move all four gestures end at. */
  const move = useCallback(
    (childId: string | null, parentId: string | null) => {
      const moving = componentOf(shape, childId);
      if (!moving || !parentId) return;
      if (forbidden(childId as string).has(parentId)) {
        onRefuse(`${moving.name} cannot go inside something that is already inside it`);
        return;
      }
      const parent = componentOf(shape, parentId);
      if ((parent?.id ?? null) === moving.parentId) return; // already there
      onReparent(moving, parent?.id ?? null, parent?.name ?? bo.name);
    },
    [bo.name, forbidden, onRefuse, onReparent, shape],
  );

  const isValid: IsValidConnection = useCallback(
    (c: Connection | Edge) => {
      if (!c.source || !c.target || c.source === c.target) return false;
      // Only a component can be put inside something; the object is the root.
      if (!c.target.startsWith('component:')) return false;
      return !forbidden(c.target).has(c.source);
    },
    [forbidden],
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
      setNodes(toNodes(shape, chosen, null, lit)); // tidy again, whatever happened
      move(node.id, into);
    },
    [chosen, drag, lit, move, setNodes, shape],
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
        /* Drawing an edge from one node to another puts the second inside
           the first - the edge and the nesting are the same fact. */
        onConnect={(c: Connection) => move(c.target, c.source)}
        onReconnect={((_old, next) => move(next.target, next.source)) as OnReconnect}
        /* Cutting the edge takes the component out of its parent, back to the
           top level of the object. A top-level one is already there. */
        onEdgesDelete={(gone) => {
          for (const edge of gone) {
            const moving = componentOf(shape, edge.target);
            if (!moving) continue;
            if (moving.parentId === null) {
              onRefuse(`${moving.name} is already at the top level of ${bo.name}`);
              continue;
            }
            onReparent(moving, null, bo.name);
          }
        }}
        isValidConnection={isValid}
        colorMode={dark ? 'dark' : 'light'}
        fitView
        fitViewOptions={FIT}
        minZoom={0.3}
        maxZoom={1.6}
        nodesConnectable
        nodesDraggable
        edgesFocusable
        edgesReconnectable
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
