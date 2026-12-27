import { useReactFlowStoreApi, type InternalNode, type OnNodeDrag } from "@xyflow/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { CanvasFigure } from "../../../../src/core/canvasFigure.ts";
import { targetKey, type BindBox } from "../../../../src/core/figureModel.ts";
import type { CanvasOp, PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import type { CanvasFreeItem, Place } from "./canvas-board.ts";
import { freeNodeId, type buildCanvasNodes, type CanvasFlowNode } from "./canvas-nodes.ts";
import { figureEngine } from "./figures/figure-engine.ts";
import { CANVAS_SPACE } from "./figures/figure-press.ts";
import { boundTargets, targetMapOf } from "./figures/figure-resolve.ts";
import { gripFigures } from "./figures/figure-targets.ts";
import { figureTools, type FigureToolsState } from "./figures/figure-tools.ts";
import { usePlanning } from "./planning-context.ts";

export type Board = ReturnType<typeof buildCanvasNodes>;

type Offset = FigureToolsState["drag"];

export interface CanvasDragPreview {
  readonly figures?: readonly CanvasFigure[] | undefined;
  readonly targetOverrides?: ReadonlyMap<string, BindBox> | undefined;
}

export interface CanvasDragPreviewStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => CanvasDragPreview;
}

export interface CanvasDrag {
  readonly id: string;
  readonly position: Place;
}

type Internal = InternalNode<CanvasFlowNode>;

type TouchedNodes = Map<string, { internal: Internal; resting: Internal }>;

type NodeMove = { position: Place; positionAbsolute: Place; positionChanged: boolean };

function indexBoard(board: Board) {
  const rows = new Map<string, BindBox[]>();

  for (const box of board.targets) {
    if (!("row" in box.target)) continue;
    const row = rows.get(box.target.row) ?? [];
    row.push(box);
    rows.set(box.target.row, row);
  }

  const nodes = new Map(board.nodes.map((node) => [node.id, node]));

  return { nodes, rows, targets: targetMapOf(board.targets) };
}

const indexes = new WeakMap<Board, ReturnType<typeof indexBoard>>();

function canvasIndex(board: Board) {
  const index = indexes.get(board) ?? indexBoard(board);
  indexes.set(board, index);

  return index;
}

const addPlace = (a: Place, b: Place) => ({ x: a.x + b.x, y: a.y + b.y });

function patchNodeLookup(
  board: Board,
  nodeLookup: Map<string, Internal>,
  touched: TouchedNodes,
  moves?: ReadonlyMap<string, NodeMove>,
) {
  const changed = new Set<string>();

  for (const [id, entry] of touched) {
    if (moves?.has(id)) continue;
    touched.delete(id);

    if (nodeLookup.get(id) !== entry.internal) continue;
    const { nodes } = canvasIndex(board);
    const node = nodes.get(id);

    if (!node) continue;
    const parent = node.parentId && nodes.get(node.parentId);
    const positionAbsolute = parent ? addPlace(parent.position, node.position) : node.position;
    const internals = { ...entry.resting.internals, positionAbsolute, userNode: node };
    nodeLookup.set(id, { ...entry.resting, position: node.position, internals });
    changed.add(id);
  }

  for (const [id, move] of moves ?? []) {
    const current = nodeLookup.get(id);

    if (!current) continue;
    const entry = touched.get(id);
    const resting = entry?.internal === current ? entry.resting : current;
    const { position, positionAbsolute, positionChanged } = move;

    const userNode = positionChanged
      ? { ...current.internals.userNode, position }
      : current.internals.userNode;

    const internals = { ...current.internals, positionAbsolute, userNode };
    const internal = { ...current, position, internals };
    nodeLookup.set(id, internal);
    touched.set(id, { internal, resting });
    changed.add(id);
  }

  return changed;
}

function gripOffset(item: CanvasFreeItem, position: Place, selected: readonly string[]) {
  return {
    ids: new Set(selected.includes(item.id) ? selected : [item.id]),
    dx: position.x - item.x,
    dy: position.y - item.y,
  };
}

/** The ops of a grip drag, each guarded by the rev its item had on `board`, the drag's start. */
export function gripMoves(
  board: Board,
  item: CanvasFreeItem,
  position: Place,
  selected: readonly string[],
): CanvasOp[] {
  const drag = { id: freeNodeId(item.id), position };
  const preview = dragPreview(board, selected, drag, undefined);

  const moves = preview.nodes.flatMap((node, i): CanvasOp[] => {
    if (node.type !== "free" || node === board.nodes[i]) return [];
    const { id, rev } = node.data.item;

    return [{ op: "move", id, ...node.position, expected: { rev: rev ?? 0 } }];
  });

  const puts = preview.figures.flatMap((entry, i): CanvasOp[] =>
    entry === board.figures[i]
      ? []
      : [{ op: "put", item: entry, expected: { rev: entry.rev ?? 0 } }],
  );

  return [...moves, ...puts];
}

function computeDragDelta(
  board: Board,
  selected: readonly string[],
  drag: CanvasDrag | undefined,
  offset: Offset,
) {
  const { nodes, rows, targets } = canvasIndex(board);
  const movedNodes = new Map<string, NodeMove>();
  const targetOverrides = new Map<string, BindBox>();
  let figures: readonly CanvasFigure[] = board.figures;
  const grip = drag && nodes.get(drag.id);

  function move(id: string, position: Place, positionAbsolute = position, positionChanged = true) {
    movedNodes.set(id, { position, positionAbsolute, positionChanged });
  }

  function place(key: string, position: Place) {
    const box = targets.get(key);

    if (box) targetOverrides.set(key, { ...box, ...position });
  }

  if (drag && grip?.type === "row") {
    const { kind, row } = grip.data;
    move(grip.id, drag.position);

    if (kind === "active" || kind === "temp") {
      for (const shot of board.shots) {
        if (shot.parentId === grip.id)
          move(shot.id, shot.position, addPlace(drag.position, shot.position), false);
      }
    }

    if (row) {
      const delta = { x: drag.position.x - grip.position.x, y: drag.position.y - grip.position.y };

      for (const box of rows.get(row.id) ?? []) place(targetKey(box.target), addPlace(box, delta));
    }
  } else if (drag && grip?.type === "shot") {
    const parent = nodes.get(grip.parentId ?? "");
    const absolute = parent ? addPlace(parent.position, drag.position) : drag.position;
    move(grip.id, drag.position, absolute);
    const cut = grip.data.shot.id;

    if (cut !== undefined && parent?.type === "row" && parent.data.row)
      place(targetKey({ row: parent.data.row.id, cut }), absolute);
  } else {
    const group =
      drag && grip?.type === "free"
        ? gripOffset(grip.data.item, drag.position, selected)
        : undefined;

    const mixed = group ?? (grip ? undefined : offset);

    if (mixed) {
      for (const item of mixed.ids) {
        const node = nodes.get(freeNodeId(item));

        if (node?.type !== "free") continue;

        const position =
          drag?.id === node.id
            ? drag.position
            : addPlace(node.position, { x: mixed.dx, y: mixed.dy });

        move(node.id, position);
        place(targetKey({ item }), position);
      }
    }

    if (group && group.ids.size > 1 && figures.some((f) => group.ids.has(f.id)))
      figures = gripFigures(figures, board.targets, group);
  }

  return { movedNodes, figures, targetOverrides };
}

export function dragPreview(
  board: Board,
  selected: readonly string[],
  drag: CanvasDrag | undefined,
  offset: Offset,
) {
  const { movedNodes, figures, targetOverrides } = computeDragDelta(board, selected, drag, offset);

  const nodes = board.nodes.map((node) => {
    const move = movedNodes.get(node.id);

    return move?.positionChanged ? { ...node, position: move.position } : node;
  });

  const targets = targetOverrides.size
    ? board.targets.map((box) => targetOverrides.get(targetKey(box.target)) ?? box)
    : board.targets;

  return { nodes, figures, targets };
}

const IDLE_PREVIEW: CanvasDragPreview = {};

function previewStore() {
  let snapshot = IDLE_PREVIEW;
  const listeners = new Set<() => void>();

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    publish(next: CanvasDragPreview) {
      if (next === snapshot) return;
      snapshot = next;

      for (const listener of listeners) listener();
    },
  };
}

export function pointerOf(event: MouseEvent | TouchEvent) {
  if ("clientX" in event) return { x: event.clientX, y: event.clientY };
  const touch = event.changedTouches[0];

  return touch !== undefined ? { x: touch.clientX, y: touch.clientY } : { x: 0, y: 0 };
}

export function useCanvasDrag(board: Board, selected: readonly string[], canvasWindow: Window) {
  const { nodesStore, optionsStore } = useReactFlowStoreApi<CanvasFlowNode>();
  const { canvas } = usePlanning()!;
  const { nodes, figures, targets } = board;
  const [preview] = useState(previewStore);
  const [touched] = useState<TouchedNodes>(() => new Map());
  const start = useRef<{ board: Board; canvas: PlanningCanvas } | undefined>(undefined);
  const activeDrag = useRef<CanvasDrag | undefined>(undefined);
  const offset = useRef<Offset>(undefined);
  const frame = useRef<{ win: Window; id: number } | undefined>(undefined);
  const boundKeys = useMemo(() => boundTargets(figures), [figures]);

  function apply(moves?: ReadonlyMap<string, NodeMove>) {
    const changed = patchNodeLookup(board, nodesStore.getState().nodeLookup, touched, moves);

    if (changed.size) optionsStore.getState().pubSub.publishNodes(changed);
  }

  function flush() {
    frame.current = undefined;
    const delta = computeDragDelta(board, selected, activeDrag.current, offset.current);
    apply(delta.movedNodes);

    if (!activeDrag.current && !offset.current) return preview.publish(IDLE_PREVIEW);
    const view = figureEngine.view(CANVAS_SPACE);
    const figuresMoved = delta.figures !== figures;
    const overrides = delta.targetOverrides;

    const affects =
      figuresMoved ||
      view.live ||
      view.pending.length ||
      view.draft ||
      [...overrides.keys()].some((key) => boundKeys.has(key));

    preview.publish(
      affects
        ? {
            figures: figuresMoved ? delta.figures : undefined,
            targetOverrides: overrides.size ? overrides : undefined,
          }
        : IDLE_PREVIEW,
    );
  }

  const latest = useRef(flush);
  useLayoutEffect(() => {
    latest.current = flush;
  });

  const schedule = useCallback(() => {
    if (frame.current !== undefined) return;

    if (!canvasWindow.requestAnimationFrame) return latest.current();
    const id = canvasWindow.requestAnimationFrame(() => latest.current());
    frame.current = { win: canvasWindow, id };
  }, [canvasWindow]);

  const cancel = useCallback(() => {
    if (frame.current !== undefined) frame.current.win.cancelAnimationFrame(frame.current.id);
    frame.current = undefined;
  }, []);

  useEffect(() => {
    function sync() {
      const { gesture, drag } = figureTools.get();
      const next = gesture ? drag : undefined;

      if (next === offset.current) return;
      offset.current = next;

      if (next || activeDrag.current) return schedule();
      cancel();
      latest.current();
    }

    sync();
    const unsubscribe = figureTools.subscribe(sync);

    return () => {
      cancel();
      unsubscribe();
    };
  }, [schedule, cancel]);

  useEffect(() => {
    const removed = activeDrag.current && !canvasIndex(board).nodes.has(activeDrag.current.id);

    if (removed) {
      activeDrag.current = undefined;
      start.current = undefined;
    }

    if (removed || activeDrag.current || offset.current) {
      cancel();
      latest.current();
    } else {
      const { nodeLookup } = nodesStore.getState();

      for (const [id, entry] of touched)
        if (nodeLookup.get(id) !== entry.internal) touched.delete(id);
    }
  }, [board, nodesStore, touched, cancel]);

  const onNodeDragStart: OnNodeDrag<CanvasFlowNode> = () => {
    start.current = { board, canvas };
  };

  const onNodeDrag: OnNodeDrag<CanvasFlowNode> = (_, { id, position }) => {
    const last = activeDrag.current;

    if (last?.id === id && last.position.x === position.x && last.position.y === position.y) return;
    activeDrag.current = { id, position };
    schedule();
  };

  function finish() {
    cancel();
    activeDrag.current = undefined;
    preview.publish(IDLE_PREVIEW);
    const started = start.current ?? { board, canvas };
    start.current = undefined;

    return started;
  }

  return {
    nodes,
    figures,
    targets,
    selected,
    resting: board,
    preview,
    onNodeDragStart,
    onNodeDrag,
    finish,
    restore: () => apply(),
  };
}
