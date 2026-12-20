import { Background, ReactFlow, useReactFlow, type OnNodeDrag } from "@xyflow/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { rowsOf } from "../../../../src/core/planningCanvas.ts";
import { api } from "../../api.ts";
import { useLive } from "../../hooks.ts";
import { useMessages } from "../../i18n/index.ts";
import { canvasOpening, frameRow } from "../../lib/canvas-viewport.ts";
import { useEditorSession } from "../../lib/editor-session.ts";
import { LiveState } from "../../lib/live.ts";
import { planningEntry } from "../../lib/planning-entry.ts";
import type { Concept, Shot } from "../../lib/storyboard.ts";
import { CanvasAgentChange } from "./canvas-agent-change.tsx";
import type { CanvasCut } from "./canvas-board.ts";
import {
  canvasMoves,
  CUT_HEIGHT,
  CUT_WIDTH,
  insertIndex,
  insertShot,
  insideRow,
  moveShot,
  reorderIndex,
  temporaryRowPlace,
} from "./canvas-board.ts";
import { useFrameNewItems } from "./canvas-framing.ts";
import { freeTypes } from "./canvas-free.tsx";
import { rowBoxOf, rowNodeId, TEMP_ROW_NODE_ID, type CanvasFlowNode } from "./canvas-nodes.ts";
import { rowTypes } from "./canvas-row.tsx";
import { usePlanning } from "./planning-context.ts";
import { shotTypes } from "./story-shot.tsx";
import {
  clearFocusedRow,
  focusedRow,
  overview as fit,
  rememberViewport,
  savedViewport,
} from "./story-viewport.ts";

const nodeTypes = { ...shotTypes, ...rowTypes, ...freeTypes };

const proOptions = { hideAttribution: true };

interface Props {
  itemId: string;
  nodes: CanvasFlowNode[];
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

function pointerOf(event: MouseEvent | TouchEvent) {
  if ("clientX" in event) return { x: event.clientX, y: event.clientY };
  const touch = event.changedTouches[0];

  return touch !== undefined ? { x: touch.clientX, y: touch.clientY } : { x: 0, y: 0 };
}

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
  nodes,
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
  const { canvas, item: planningItem, page, sendOps, writer } = usePlanning()!;
  const created = planningItem.doc.created;
  const flow = useReactFlow<CanvasFlowNode>();
  const [focus] = useState(() => focusedRow(itemId));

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

  const [drag, setDrag] = useState<{ id: string; position: { x: number; y: number } }>();
  const planRef = useRef(plan);

  useFrameNewItems(nodes);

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

    const observer = new ResizeObserver(() => {
      if (measure()) observer.disconnect();
    });

    observer.observe(element);

    return () => observer.disconnect();
  }, []);

  function currentPlan() {
    return session.get("storyDrafts").get(page.key) ?? planRef.current;
  }

  function withdraw(insertedId: string) {
    const latest = currentPlan();
    const index = latest.shots.findIndex((entry) => entry.id === insertedId);

    if (index >= 0) change({ ...latest, shots: latest.shots.toSpliced(index, 1) });
    else refresh();
  }

  async function finishLooseDrop(cut: CanvasCut, insertedId: string) {
    try {
      await writer.flush();
    } catch {
      withdraw(insertedId);

      return;
    }

    if (await sendOps([{ op: "remove", id: cut.id }])) return;

    if (await sendOps([{ op: "remove", id: cut.id }])) return;
    withdraw(insertedId);
  }

  const flowNodes =
    drag === undefined
      ? nodes
      : nodes.map((node) => (node.id === drag.id ? { ...node, position: drag.position } : node));

  const onNodeDrag: OnNodeDrag<CanvasFlowNode> = (_, node) => {
    setDrag((current) =>
      current?.id === node.id &&
      current.position.x === node.position.x &&
      current.position.y === node.position.y
        ? current
        : { id: node.id, position: node.position },
    );
  };

  function rowOrigin() {
    const active = rowsOf(canvas).find((row) => row.version === page.key);

    return active !== undefined ? { x: active.x, y: active.y } : temporaryRowPlace(canvas.items);
  }

  const moves = canvasMoves({ pan, comparing, editing, previewing, planLocked: locked });

  const onNodeDragStop: OnNodeDrag<CanvasFlowNode> = (event, node) => {
    setDrag(undefined);

    if (node.type === "row") {
      if (moves.layoutLocked) return;
      const row = node.data.row;

      if (row === undefined) return;
      void sendOps([
        { op: "move", id: row.id, x: Math.round(node.position.x), y: Math.round(node.position.y) },
      ]);

      return;
    }

    if (node.type === "free") {
      if (moves.layoutLocked) return;
      const item = node.data.item;

      if (item.kind !== "cut" || !moves.cut) {
        void sendOps([
          {
            op: "move",
            id: item.id,
            x: Math.round(node.position.x),
            y: Math.round(node.position.y),
          },
        ]);

        return;
      }

      const pointer = flow.screenToFlowPosition(pointerOf(event));
      const origin = rowOrigin();
      const base = currentPlan();
      const count = base.shots.length;

      if (!insideRow(origin, count, pointer)) {
        void sendOps([
          {
            op: "move",
            id: item.id,
            x: Math.round(node.position.x),
            y: Math.round(node.position.y),
          },
        ]);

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
      void finishLooseDrop(cut, insertedId);

      return;
    }

    if (!moves.cut) return;

    const origin = rowOrigin();

    const absolute = {
      x: origin.x + node.position.x,
      y: origin.y + node.position.y,
    };

    const center = {
      x: absolute.x + CUT_WIDTH / 2,
      y: absolute.y + CUT_HEIGHT / 2,
    };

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

    void sendOps([{ op: "add", item: cut }]).then((ok) => {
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
    });
  };

  const rowBox = opening.kind === "row" ? rowBoxOf(nodes, opening.node) : undefined;

  const openViewport =
    opening.kind === "remembered"
      ? opening.viewport
      : opening.kind === "row" && rowBox !== undefined && pane !== undefined
        ? frameRow(rowBox, pane)
        : undefined;

  const fitAll = opening.kind === "fit" || (opening.kind === "row" && rowBox === undefined);

  const ready = opening.kind !== "row" || rowBox === undefined || pane !== undefined;

  return (
    <div ref={holder} className="size-full">
      {ready && (
        <ReactFlow<CanvasFlowNode>
          className="[&_.react-flow__node.draggable]:cursor-default [&_.react-flow__node.draggable.dragging]:cursor-grabbing"
          nodes={flowNodes}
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
          fitView={fitAll}
          fitViewOptions={fit}
          {...(openViewport !== undefined && { defaultViewport: openViewport })}
          minZoom={0.12}
          maxZoom={2.5}
          proOptions={proOptions}
          onMoveEnd={(_, viewport) => rememberViewport({ root, itemId, created }, viewport)}
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onNodeDragStop}
        >
          <Background gap={22} size={1.2} color="var(--muted-foreground)" className="opacity-35" />
          <CanvasAgentChange />
        </ReactFlow>
      )}
    </div>
  );
}
