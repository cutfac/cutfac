import { isFigure } from "../../../../src/core/canvasFigure.ts";
import { temporaryRowPlace } from "../../../../src/core/canvasPlace.ts";
import type { Planning } from "../../../../src/core/planning.ts";
import {
  rowsOf,
  type CanvasRow,
  type PlanningCanvas,
} from "../../../../src/core/planningCanvas.ts";
import { frameRow, type CanvasViewport, type PaneSize } from "../../lib/canvas-viewport.ts";
import type { EditorSession } from "../../lib/editor-session.ts";
import { workingRow } from "../../lib/row-meta.ts";
import type { StorySend } from "../../lib/story-machine.ts";
import type { Beat, Concept, Shot, StoryboardEdit, StoryTarget } from "../../lib/storyboard.ts";
import {
  canvasMoves,
  cutPosition,
  CUT_HEIGHT,
  CUT_WIDTH,
  itemSize,
  rowSize,
  type ActiveRowSelection,
  type CanvasBox,
  type Rect,
} from "./canvas-board.ts";
import { rowPlan } from "./canvas-data.ts";
import type { FreeFlowNode } from "./canvas-free.tsx";
import type { RowFlowNode } from "./canvas-row.tsx";
import type { CompareState } from "./creative-page.ts";
import type { ShotNode } from "./story-shot.tsx";

export type CanvasFlowNode = ShotNode | RowFlowNode | FreeFlowNode;

export const rowNodeId = (id: string) => `row:${id}`;

export const TEMP_ROW_NODE_ID = "row:temp";

export function panToRows(
  rows: readonly Rect[],
  pane: PaneSize,
  viewport: CanvasViewport,
  padding: number,
): CanvasViewport {
  const { zoom } = viewport;

  function pan(axis: "x" | "y", size: "width" | "height") {
    const start = Math.min(...rows.map((row) => row[axis]));
    const end = Math.max(...rows.map((row) => row[axis] + row[size]));
    const leading = padding - start * zoom;
    const trailing = pane[size] - padding - end * zoom;

    return Math.max(leading, Math.min(viewport[axis], trailing));
  }

  return { x: pan("x", "width"), y: pan("y", "height"), zoom };
}

export function rowBoxOf(nodes: readonly CanvasFlowNode[], id: string) {
  const node = nodes.find((entry) => entry.id === id);

  if (node === undefined) return undefined;

  const width = node.width ?? node.measured?.width ?? 0;
  const height = node.height ?? node.measured?.height ?? 0;

  if (width <= 0 || height <= 0) return undefined;

  return { x: node.position.x, y: node.position.y, width, height };
}

export function openHistoryVersion(
  session: EditorSession,
  { id, index, version, kind }: { id: string; index: number; version: string; kind: string },
) {
  session.set("storyPick", { id, index, version });
  session.set("canvasJump", kind === "board" ? version : undefined);
}

export function takeHistoryViewport(
  session: EditorSession,
  pageKey: string,
  nodes: readonly CanvasFlowNode[],
  pane: PaneSize,
) {
  if (session.get("canvasJump") !== pageKey) return;
  session.set("canvasJump", undefined);

  const row = rowBoxOf(nodes, TEMP_ROW_NODE_ID);

  return row && frameRow(row, pane);
}

export const shotNodeId = (id: string | undefined, number: number) => `shot:${id ?? number}`;

export const freeNodeId = (id: string) => `free:${id}`;

export interface CanvasNodesInput {
  canvas: PlanningCanvas;
  book: Planning;
  pageKey: string;
  plan: Concept;
  shown: Concept;
  beats: readonly Beat[];
  editing: boolean;
  locked: boolean;
  blocked: boolean;
  pan: boolean;
  comparing: boolean;
  previewing: boolean;
  updated: boolean;
  compare: CompareState | undefined;
  index: number;
  selection: StoryTarget | undefined;
  selectedItems: readonly string[];
  selectItem: (id: string, shift: boolean) => void;
  edit: StoryboardEdit | undefined;
  choose: (target: StoryTarget | undefined) => void;
  cancel: () => void;
  dispatch: StorySend;
  change: (next: Concept) => void;
  refit: () => void;
}

export function buildCanvasNodes(input: CanvasNodesInput) {
  const {
    canvas,
    book,
    pageKey,
    plan,
    shown,
    beats,
    editing,
    locked,
    blocked,
    pan,
    comparing,
    previewing,
    updated,
    compare,
    index,
    selection,
    selectedItems,
    selectItem,
    edit,
    choose,
    cancel,
    dispatch,
    change,
    refit,
  } = input;

  const rows = rowsOf(canvas);
  const working = workingRow(book);
  const activeRow: CanvasRow | undefined = rows.find((row) => row.version === pageKey);
  const parentId = activeRow === undefined ? TEMP_ROW_NODE_ID : rowNodeId(activeRow.id);
  const moves = canvasMoves({ pan, comparing, editing, previewing, planLocked: locked });
  const disabled = locked || comparing;
  const tempPlace = activeRow === undefined ? temporaryRowPlace(canvas.items) : undefined;
  const boxes: CanvasBox[] = [];

  const rowNodes: RowFlowNode[] = rows.map((row) => {
    const active = row.id === activeRow?.id;
    const rowShown = active ? shown : rowPlan(book, row.version);
    const size = rowSize(rowShown?.shots.length ?? 0);

    boxes.push({ id: row.id, kind: "row", x: row.x, y: row.y, ...size });

    return {
      id: rowNodeId(row.id),
      type: "row",
      position: { x: row.x, y: row.y },
      width: size.width,
      height: size.height,
      measured: { width: size.width, height: size.height },
      draggable: moves.row,
      dragHandle: "[data-canvas-grip]",
      zIndex: 0,
      data: {
        kind: active ? "active" : "inactive",
        working: row.version === working,
        row,
        plan: rowShown,
        locked: disabled,
        canDrag: moves.row,
        rowActions: moves.rowActions,
        selected: selectedItems.includes(row.id),
      },
    };
  });

  if (tempPlace !== undefined) {
    const size = rowSize(beats.length);

    rowNodes.push({
      id: TEMP_ROW_NODE_ID,
      type: "row",
      position: tempPlace,
      width: size.width,
      height: size.height,
      measured: { width: size.width, height: size.height },
      draggable: false,
      zIndex: 0,
      data: {
        kind: "temp",
        working: pageKey === working,
        row: undefined,
        plan: shown,
        locked: disabled,
        canDrag: false,
        rowActions: moves.rowActions,
        selected: false,
      },
    });
  }

  const activeRowBox: ActiveRowSelection = {
    id: activeRow?.id,
    x: activeRow?.x ?? tempPlace?.x ?? 0,
    y: activeRow?.y ?? tempPlace?.y ?? 0,
    count: beats.length,
  };

  const shots: ShotNode[] = beats.map(({ start, end, shot }, i) => {
    const number = i + 1;

    const edited =
      shot.id && edit?.shotIds
        ? edit.shotIds.includes(shot.id)
        : edit?.plan.shots.length === shown.shots.length && edit.selected.includes(number);

    const changed =
      compare !== undefined
        ? shot.id !== undefined && compare.changed.includes(shot.id)
        : !updated && edited;

    const active = previewing
      ? index === i
      : selection
        ? selection.selected.includes(number)
        : changed && (compare === undefined || comparing);

    return {
      id: shotNodeId(shot.id, number),
      type: "shot",
      parentId,
      position: cutPosition(i),
      width: CUT_WIDTH,
      height: CUT_HEIGHT,
      measured: { width: CUT_WIDTH, height: CUT_HEIGHT },
      draggable: moves.cut,
      dragHandle: "[data-canvas-grip]",
      zIndex: 1,
      data: {
        number,
        shot,
        start,
        end,
        active,
        changed: changed && compare !== undefined && !comparing,
        editing: editing && index === i,
        locked,
        canDrag: moves.cut,
        only: beats.length === 1,
        next: number < beats.length,
        region: active && !previewing ? (selection ? selection.region : edit?.region) : undefined,
        choose: () => {
          if (!blocked) choose({ selected: [number] });
        },
        inspect: () => dispatch({ type: "inspect", index: i, ends: beats.map((b) => b.end) }),
        forget: () => {
          const { frame: _, ...sketch } = shot;

          change({ ...plan, shots: plan.shots.with(i, sketch) });
          cancel();
        },
        edit: () => (editing && index === i ? cancel() : dispatch({ type: "edit", index: i })),
        update: (patch: Partial<Shot>) =>
          change({ ...plan, shots: plan.shots.with(i, { ...shot, ...patch }) }),
        insert: () => {
          const blank: Shot = {
            id: crypto.randomUUID(),
            seconds: 2,
            sketch: "",
            visual: "",
            line: "",
            purpose: "",
          };

          change({ ...plan, shots: plan.shots.toSpliced(i + 1, 0, blank) });
          dispatch({ type: "edit", index: i + 1 });
        },
        remove: () => {
          change({ ...plan, shots: plan.shots.toSpliced(i, 1) });
          cancel();
          refit();
        },
      },
    };
  });

  const freeNodes: FreeFlowNode[] = canvas.items.flatMap((item) => {
    if (item.kind === "row" || isFigure(item)) return [];
    const size = itemSize(item);

    boxes.push({ id: item.id, kind: item.kind, x: item.x, y: item.y, ...size });

    return [
      {
        id: freeNodeId(item.id),
        type: "free" as const,
        position: { x: item.x, y: item.y },
        width: size.width,
        height: size.height,
        measured: { width: size.width, height: size.height },
        draggable: moves.free,
        dragHandle: "[data-canvas-grip]",
        zIndex: 1,
        data: {
          item,
          locked: moves.layoutLocked,
          canDrag: moves.free,
          selected: selectedItems.includes(item.id),
          select: (shift: boolean) => {
            if (!blocked && !pan) selectItem(item.id, shift);
          },
        },
      },
    ];
  });

  return { nodes: [...rowNodes, ...shots, ...freeNodes], shots, boxes, active: activeRowBox };
}
