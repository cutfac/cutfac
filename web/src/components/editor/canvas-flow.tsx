import { Background, ReactFlow, useReactFlow, type OnNodeDrag, type Rect } from "@xyflow/react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { rowsOf, type PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import { api } from "../../api.ts";
import { useLive } from "../../hooks.ts";
import { useMessages } from "../../i18n/index.ts";
import {
  BOTTOM_TOOLBAR_CLEARANCE,
  canvasOpening,
  frameRow,
  frameRowsWithCompanion,
  INITIAL_FIT_MIN_ZOOM,
  READABLE_ZOOM,
} from "../../lib/canvas-viewport.ts";
import { useEditorSession } from "../../lib/editor-session.ts";
import { LiveState } from "../../lib/live.ts";
import { planningEntry } from "../../lib/planning-entry.ts";
import type { Concept, Shot } from "../../lib/storyboard.ts";
import { CanvasAgentChange } from "./canvas-agent-change.tsx";
import type { CanvasBox, CanvasCut } from "./canvas-board.ts";
import {
  canvasMoves,
  CUT_HEIGHT,
  CUT_WIDTH,
  insertIndex,
  insertShot,
  insideRow,
  moveShot,
  reconcileLooseDrop,
  reorderIndex,
  temporaryRowPlace,
} from "./canvas-board.ts";
import { useFrameNewItems } from "./canvas-framing.ts";
import { freeTypes } from "./canvas-free.tsx";
import {
  dragPreview,
  gripMoves,
  rowBoxOf,
  rowNodeId,
  TEMP_ROW_NODE_ID,
  type buildCanvasNodes,
  type CanvasDrag,
  type CanvasFlowNode,
} from "./canvas-nodes.ts";
import { rowTypes } from "./canvas-row.tsx";
import { CanvasFigureLayer } from "./figures/canvas-figure-layer.tsx";
import { freezeTargets, retargetCut } from "./figures/figure-targets.ts";
import { figureTools } from "./figures/figure-tools.ts";
import { usePlanning } from "./planning-context.ts";
import { shotTypes } from "./story-shot.tsx";
import {
  clearFocusedRow,
  focusedCompanion,
  focusedRow,
  overview,
  overviewViewport,
  rememberViewport,
  savedViewport,
} from "./story-viewport.ts";

const nodeTypes = { ...shotTypes, ...rowTypes, ...freeTypes };

const proOptions = { hideAttribution: true };

const framePad = { x: overview.padding, top: overview.padding, bottom: BOTTOM_TOOLBAR_CLEARANCE };

interface Props {
  itemId: string;
  scene: ReturnType<typeof useCanvasDrag>;
  boxes: readonly CanvasBox[];
  all: Rect;
  plan: Concept;
  pan: boolean;
  panButtons: boolean | number[];
  locked: boolean;
  editing: boolean;
  comparing: boolean;
  previewing: boolean;
  change: (next: Concept) => void;
  refresh: () => void;
}

function currentOffset() {
  const { gesture, drag } = figureTools.get();

  return gesture ? drag : undefined;
}

export function useCanvasDrag(
  board: ReturnType<typeof buildCanvasNodes>,
  selected: readonly string[],
) {
  const [drag, setDrag] = useState<CanvasDrag>();
  const { canvas } = usePlanning()!;
  const start = useRef<{ board: typeof board; canvas: PlanningCanvas } | undefined>(undefined);
  const offset = useSyncExternalStore(figureTools.subscribe, currentOffset);
  const { nodes, figures, targets } = board;

  const onNodeDragStart: OnNodeDrag<CanvasFlowNode> = () => {
    start.current = { board, canvas };
  };

  const onNodeDrag: OnNodeDrag<CanvasFlowNode> = (_, node) => {
    setDrag((current) =>
      current?.id === node.id &&
      current.position.x === node.position.x &&
      current.position.y === node.position.y
        ? current
        : { id: node.id, position: node.position },
    );
  };

  const live =
    drag || offset ? dragPreview(board, selected, drag, offset) : { nodes, figures, targets };

  /** The board as it was when the drag began, whose revs the drop is guarded by. */
  function finish() {
    const started = start.current ?? { board, canvas };
    start.current = undefined;
    setDrag(undefined);

    return started;
  }

  return { ...live, selected, resting: board, onNodeDragStart, onNodeDrag, finish };
}

function pointerOf(event: MouseEvent | TouchEvent) {
  if ("clientX" in event) return { x: event.clientX, y: event.clientY };
  const touch = event.changedTouches[0];

  return touch !== undefined ? { x: touch.clientX, y: touch.clientY } : { x: 0, y: 0 };
}

export const openingOverview = (all: Rect, width: number, height: number) =>
  overviewViewport(all, width, height, framePad);

export function CanvasFlow(props: Props) {
  const workspace = useLive("workspace", api.workspace);
  const root = workspace.data?.root;

  if (root !== undefined) return <CanvasFlowScope key={root} {...props} root={root} />;

  if (!LiveState.$is("Failed")(workspace.state)) return <div className="size-full" />;

  return <CanvasFlowScope {...props} root="" />;
}

function CanvasFlowScope({
  itemId,
  root,
  scene,
  boxes,
  all,
  plan,
  pan,
  panButtons,
  locked,
  editing,
  comparing,
  previewing,
  change,
  refresh,
}: Props & { root: string }) {
  const t = useMessages().canvas;
  const session = useEditorSession();

  const {
    canvas,
    item: planningItem,
    page,
    commitCanvas,
    holdShot,
    writer,
    activeRowId,
    reload,
  } = usePlanning()!;

  const { nodes, figures, targets, selected } = scene;
  const created = planningItem.doc.created;
  const flow = useReactFlow<CanvasFlowNode>();
  const [focus] = useState(() => focusedRow(itemId));
  const [companion] = useState(() => focusedCompanion(itemId));

  const [opening] = useState(() => {
    const entry = planningEntry(page.book)?.rowId;

    const openTemporaryRow =
      session.get("canvasJump") === page.key &&
      nodes.some((node) => node.type === "row" && node.data.kind === "temp");

    return canvasOpening({
      historyRow: openTemporaryRow ? TEMP_ROW_NODE_ID : undefined,
      remembered: savedViewport({ root, itemId, created }),
      focused: focus,
      entry: entry === undefined ? undefined : rowNodeId(entry),
    });
  });

  const holder = useRef<HTMLDivElement>(null);
  const [pane, setPane] = useState<{ width: number; height: number }>();

  const planRef = useRef(plan);

  useFrameNewItems(scene.resting.nodes);

  useLayoutEffect(() => {
    if (
      pane &&
      opening.kind === "row" &&
      opening.node === TEMP_ROW_NODE_ID &&
      session.get("canvasJump") === page.key
    )
      session.set("canvasJump", undefined);
  }, [opening, page.key, pane, session]);

  useLayoutEffect(() => {
    planRef.current = plan;
  }, [plan]);

  useEffect(() => {
    if (focus === undefined) return;

    clearFocusedRow(itemId, focus);
  }, [itemId, focus]);

  useLayoutEffect(() => {
    const element = holder.current;

    if (element === null) return;

    const measure = () => {
      const { width, height } = element.getBoundingClientRect();

      if (width <= 0 || height <= 0) return false;

      setPane({ width, height });

      return true;
    };

    if (measure()) return;

    const view = element.ownerDocument.defaultView;

    if (!view) return;

    const observer = new view.ResizeObserver(() => {
      if (measure()) observer.disconnect();
    });

    observer.observe(element);

    return () => observer.disconnect();
  }, []);

  function currentPlan() {
    return session.get("storyDrafts").get(page.key) ?? planRef.current;
  }

  async function finishLooseDrop(cut: CanvasCut, insertedId: string, before: PlanningCanvas) {
    function reconcile(items: typeof canvas.items | undefined) {
      const latest = currentPlan();
      const result = reconcileLooseDrop(latest.shots, insertedId, cut.id, items);

      if (result.kind === "withdraw") change({ ...latest, shots: result.shots });
      else if (result.kind === "refresh") refresh();
    }

    try {
      await writer.flush();
    } catch {
      reconcile(undefined);

      return;
    }

    const bindings = activeRowId
      ? retargetCut(figures, cut.id, { row: activeRowId, cut: insertedId })
      : freezeTargets(figures, targets, (target) => "item" in target && target.item === cut.id);

    const remove = () =>
      commitCanvas([...bindings, { op: "remove", id: cut.id, expected: { rev: cut.rev ?? 0 } }], {
        record: false,
        before,
      });

    if (await remove()) return;

    const latest = await reload();

    reconcile(latest && (latest.planning?.canvas?.items ?? []));
  }

  function rowOrigin() {
    const active = rowsOf(canvas).find((row) => row.version === page.key);

    return active !== undefined ? { x: active.x, y: active.y } : temporaryRowPlace(canvas.items);
  }

  const moves = canvasMoves({ pan, comparing, editing, previewing, planLocked: locked });

  const onNodeDragStop: OnNodeDrag<CanvasFlowNode> = (event, node) => {
    const { board: started, canvas: before } = scene.finish();
    const grabbed = started.nodes.find((entry) => entry.id === node.id);
    const position = { x: Math.round(node.position.x), y: Math.round(node.position.y) };

    if (node.type === "row") {
      const row = grabbed?.type === "row" ? grabbed.data.row : undefined;

      if (moves.layoutLocked || row === undefined) return;
      void commitCanvas(
        [{ op: "move", id: row.id, ...position, expected: { rev: row.rev ?? 0 } }],
        { before },
      );

      return;
    }

    if (node.type === "free") {
      const item = grabbed?.type === "free" ? grabbed.data.item : undefined;

      if (moves.layoutLocked || item === undefined) return;
      const ops = gripMoves(started, item, position, selected);

      if (item.kind !== "cut" || !moves.cut || ops.length > 1) {
        void commitCanvas(ops, { before });

        return;
      }

      const pointer = flow.screenToFlowPosition(pointerOf(event));
      const origin = rowOrigin();
      const base = currentPlan();
      const count = base.shots.length;

      if (!insideRow(origin, count, pointer)) {
        void commitCanvas(ops, { before });

        return;
      }

      const cut: CanvasCut = item;
      const at = insertIndex(pointer, origin, count);

      const existingIds = new Set(
        base.shots.flatMap((entry) => (entry.id === undefined ? [] : [entry.id])),
      );

      const insertedId =
        cut.shot.id !== undefined && !existingIds.has(cut.shot.id)
          ? cut.shot.id
          : crypto.randomUUID();

      const insertedShot: Shot =
        cut.shot.id === insertedId ? cut.shot : { ...cut.shot, id: insertedId };

      change({ ...base, shots: insertShot(base.shots, at, insertedShot) });
      void finishLooseDrop(cut, insertedId, before);

      return;
    }

    if (!moves.cut) return;

    const origin = rowOrigin();

    const absolute = { x: origin.x + node.position.x, y: origin.y + node.position.y };

    const center = { x: absolute.x + CUT_WIDTH / 2, y: absolute.y + CUT_HEIGHT / 2 };

    const count = plan.shots.length;
    const from = node.data.number - 1;

    if (insideRow(origin, count, center)) {
      const pointer = flow.screenToFlowPosition(pointerOf(event));
      const target = reorderIndex(pointer, origin, count);

      if (target === from) refresh();
      else change({ ...plan, shots: moveShot(plan.shots, from, target) });

      return;
    }

    if (count <= 1) {
      toast(t.onlyCut);
      refresh();

      return;
    }

    const shot = plan.shots[from];

    if (shot === undefined) {
      refresh();

      return;
    }

    const cut: CanvasCut = {
      id: crypto.randomUUID(),
      kind: "cut",
      x: Math.round(absolute.x),
      y: Math.round(absolute.y),
      shot,
    };

    const bindings =
      activeRowId && shot.id
        ? retargetCut(figures, { row: activeRowId, cut: shot.id }, cut.id)
        : [];

    const release = shot.id === undefined ? () => {} : holdShot(shot.id);

    void commitCanvas([{ op: "put", item: cut, expected: { absent: true } }, ...bindings], {
      record: false,
      before,
    })
      .then((ok) => {
        if (!ok) {
          refresh();

          return;
        }

        const latest = currentPlan();

        const index =
          shot.id !== undefined
            ? latest.shots.findIndex((entry) => entry.id === shot.id)
            : latest.shots.findIndex((entry) => entry === shot);

        if (index < 0) refresh();
        else change({ ...latest, shots: latest.shots.toSpliced(index, 1) });
      })
      .finally(release);
  };

  const rowBox = opening.kind === "row" ? rowBoxOf(nodes, opening.node) : undefined;

  const companionBox =
    opening.kind === "row" && opening.node === focus && companion !== undefined
      ? rowBoxOf(nodes, companion)
      : undefined;

  const historyJump = opening.kind === "row" && opening.node === TEMP_ROW_NODE_ID;

  const openViewport =
    opening.kind === "remembered"
      ? opening.viewport
      : !pane
        ? undefined
        : rowBox
          ? companionBox
            ? frameRowsWithCompanion([companionBox], [rowBox], pane, INITIAL_FIT_MIN_ZOOM)
            : frameRow(rowBox, pane, historyJump ? READABLE_ZOOM : INITIAL_FIT_MIN_ZOOM)
          : openingOverview(all, pane.width, pane.height);

  return (
    <div ref={holder} className="size-full">
      {openViewport && (
        <ReactFlow<CanvasFlowNode>
          className="[&_.react-flow__node.draggable]:cursor-default [&_.react-flow__node.draggable.dragging]:cursor-grabbing"
          nodes={nodes}
          nodeTypes={nodeTypes}
          noWheelClassName="overflow-y-auto"
          nodesConnectable={false}
          nodesFocusable={false}
          elementsSelectable={false}
          deleteKeyCode={null}
          selectionKeyCode={null}
          panActivationKeyCode={null}
          panOnDrag={pan || panButtons}
          zoomOnDoubleClick={false}
          defaultViewport={openViewport}
          minZoom={0.12}
          maxZoom={2.5}
          proOptions={proOptions}
          onMoveEnd={(_, viewport) => rememberViewport({ root, itemId, created }, viewport)}
          onNodeDragStart={scene.onNodeDragStart}
          onNodeDrag={scene.onNodeDrag}
          onNodeDragStop={onNodeDragStop}
        >
          <Background gap={22} size={1.2} color="var(--muted-foreground)" className="opacity-35" />
          <CanvasFigureLayer
            figures={figures}
            targets={targets}
            selected={selected}
            disabled={moves.layoutLocked}
          />
          <CanvasAgentChange items={boxes} />
        </ReactFlow>
      )}
    </div>
  );
}
