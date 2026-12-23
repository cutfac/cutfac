import { isFigure } from "../../../../src/core/canvasFigure.ts";
import { temporaryRowPlace } from "../../../../src/core/canvasPlace.ts";
import type { Planning } from "../../../../src/core/planning.ts";
import {
  rowsOf,
  type CanvasOp,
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
  type CanvasFreeItem,
  type Place,
  type Rect,
} from "./canvas-board.ts";
import { rowPlan } from "./canvas-data.ts";
import type { FreeFlowNode } from "./canvas-free.tsx";
import type { RowFlowNode } from "./canvas-row.tsx";
import type { CompareState } from "./creative-page.ts";
import {
  canvasTargets,
  figureBoxes,
  freezeTargets,
  gripFigures,
} from "./figures/figure-targets.ts";
import type { FigureToolsState } from "./figures/figure-tools.ts";
import type { CrossRowCut } from "./mix-row.ts";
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

export interface CanvasDrag {
  readonly id: string;
  readonly position: Place;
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
  board: ReturnType<typeof buildCanvasNodes>,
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

export function dragPreview(
  { nodes, figures, targets }: ReturnType<typeof buildCanvasNodes>,
  selected: readonly string[],
  drag: CanvasDrag | undefined,
  offset: FigureToolsState["drag"],
) {
  const grip = drag && nodes.find((node) => node.id === drag.id);

  const group =
    drag && grip?.type === "free" ? gripOffset(grip.data.item, drag.position, selected) : undefined;

  const mixed = group ?? (offset && { ...offset, ids: new Set(offset.ids) });

  const live = nodes.map((node) => {
    if (node.id === drag?.id) return { ...node, position: drag.position };

    if (node.type !== "free" || !mixed?.ids.has(node.data.item.id)) return node;
    const { x, y } = node.position;

    return { ...node, position: { x: x + mixed.dx, y: y + mixed.dy } };
  });

  return {
    nodes: live,
    figures: group && group.ids.size > 1 ? gripFigures(figures, targets, group) : figures,
    targets: canvasTargets(live),
  };
}

export interface CanvasNodesInput {
  canvas: PlanningCanvas;
  book: Planning;
  pageKey: string;
  playingCutId?: string | undefined;
  plan: Concept | undefined;
  shown: Concept | undefined;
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
  cuts?: readonly CrossRowCut[];
  toggleCut?: (row: CanvasRow, number: number) => void;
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
    playingCutId,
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
    cuts = [],
    toggleCut,
    selectItem,
    edit,
    choose,
    cancel,
    dispatch,
    change,
    refit,
  } = input;

  const rows = shown ? rowsOf(canvas) : [];
  const working = workingRow(book);
  const activeRow: CanvasRow | undefined = rows.find((row) => row.version === pageKey);
  const parentId = activeRow === undefined ? TEMP_ROW_NODE_ID : rowNodeId(activeRow.id);
  const moves = canvasMoves({ pan, comparing, editing, previewing, planLocked: locked });
  const disabled = locked || comparing;
  const tempPlace = shown && activeRow === undefined ? temporaryRowPlace(canvas.items) : undefined;
  const boxes: CanvasBox[] = [];
  const selectedCuts = new Map<string, Set<number>>();

  for (const cut of cuts) {
    const numbers = selectedCuts.get(cut.rowId) ?? new Set<number>();
    numbers.add(cut.number);
    selectedCuts.set(cut.rowId, numbers);
  }

  function removeItem(item: CanvasRow | CanvasFreeItem): CanvasOp[] {
    const detached = freezeTargets(figures, targets, (target) =>
      "row" in target ? target.row === item.id : target.item === item.id,
    );

    return [...detached, { op: "remove", id: item.id, expected: { rev: item.rev ?? 0 } }];
  }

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
        ...(playingCutId !== undefined && { playingCutId }),
        working: row.version === working,
        row,
        plan: rowShown,
        locked: disabled,
        canDrag: moves.row,
        rowActions: moves.rowActions,
        selected: selectedItems.includes(row.id),
        selectedCuts: selectedCuts.get(row.id) ?? new Set<number>(),
        ...(!blocked &&
          !pan &&
          !previewing &&
          toggleCut && {
            toggleCut: (number: number) => toggleCut(row, number),
          }),
        removeOps: () => removeItem(row),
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
        ...(playingCutId !== undefined && { playingCutId }),
        working: pageKey === working,
        row: undefined,
        plan: shown,
        locked: disabled,
        canDrag: false,
        rowActions: moves.rowActions,
        selected: false,
        removeOps: undefined,
      },
    });
  }

  const activeRowBox: ActiveRowSelection | undefined = shown && {
    id: activeRow?.id,
    x: activeRow?.x ?? tempPlace?.x ?? 0,
    y: activeRow?.y ?? tempPlace?.y ?? 0,
    count: beats.length,
  };

  const shots: ShotNode[] =
    !shown || !plan
      ? []
      : beats.map(({ start, end, shot }, i) => {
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
            : cuts.length
              ? !!activeRow && selectedCuts.get(activeRow.id)?.has(number) === true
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
              playing: playingCutId !== undefined && shot.id === playingCutId,
              changed: changed && compare !== undefined && !comparing,
              editing: editing && index === i,
              locked,
              canDrag: moves.cut,
              toggleCut:
                activeRow !== undefined &&
                toggleCut !== undefined &&
                !blocked &&
                !pan &&
                !previewing
                  ? () => toggleCut(activeRow, number)
                  : undefined,
              only: beats.length === 1,
              next: number < beats.length,
              selectedFigures: active && !previewing ? selection?.figures : undefined,
              region:
                active && !previewing && !cuts.length
                  ? selection
                    ? selection.region
                    : edit?.region
                  : undefined,
              choose: () => {
                if (!blocked) choose({ selected: [number] });
              },
              inspect: () => dispatch({ type: "inspect", index: i, ends: beats.map((b) => b.end) }),
              forget: () => {
                const { frame: _, ...sketch } = shot;

                change({ ...plan, shots: plan.shots.with(i, sketch) });
                cancel();
              },
              edit: () =>
                editing && index === i ? cancel() : dispatch({ type: "edit", index: i }),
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
              remove: async (commit, current) => {
                const detached = freezeTargets(
                  figures,
                  targets,
                  (target) =>
                    "row" in target && target.row === activeRow?.id && target.cut === shot.id,
                );

                if (detached.length && !(await commit(detached, { record: false }))) return;
                const latest = current() ?? plan;
                const at = shot.id ? latest.shots.findIndex((s) => s.id === shot.id) : i;

                if (at < 0 || latest.shots.length <= 1) return;
                change({ ...latest, shots: latest.shots.toSpliced(at, 1) });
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
          removeOps: () => removeItem(item),
          select: (shift: boolean) => {
            if (!blocked && !pan) selectItem(item.id, shift);
          },
        },
      },
    ];
  });

  const nodes = [...rowNodes, ...shots, ...freeNodes];
  const figures = canvas.items.filter(isFigure);
  const targets = canvasTargets(nodes);
  boxes.push(...figureBoxes(figures, targets));

  return { nodes, shots, boxes, active: activeRowBox, figures, targets };
}
