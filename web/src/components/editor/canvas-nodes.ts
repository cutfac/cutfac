import type { Planning } from "../../../../src/core/planning.ts";
import {
  rowsOf,
  type CanvasRow,
  type PlanningCanvas,
} from "../../../../src/core/planningCanvas.ts";
import type { StorySend } from "../../lib/story-machine.ts";
import type { Beat, Concept, Shot, StoryboardEdit, StoryTarget } from "../../lib/storyboard.ts";
import { cutPosition, itemSize, rowSize, temporaryRowPlace } from "./canvas-board.ts";
import { rowPlan } from "./canvas-data.ts";
import type { FreeFlowNode } from "./canvas-free.tsx";
import type { RowFlowNode } from "./canvas-row.tsx";
import { HEIGHT, WIDTH, type ShotNode } from "./story-shot.tsx";

export type CanvasFlowNode = ShotNode | RowFlowNode | FreeFlowNode;

export const rowNodeId = (id: string) => `row:${id}`;

export const TEMP_ROW_NODE_ID = "row:temp";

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
  index: number;
  selection: StoryTarget | undefined;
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
    index,
    selection,
    edit,
    choose,
    cancel,
    dispatch,
    change,
    refit,
  } = input;

  const rows = rowsOf(canvas);
  const activeRow: CanvasRow | undefined = rows.find((row) => row.version === pageKey);
  const parentId = activeRow === undefined ? TEMP_ROW_NODE_ID : rowNodeId(activeRow.id);
  const canDrag = !pan && !locked && !comparing && !editing;
  const disabled = locked || comparing;

  const rowNodes: RowFlowNode[] = rows.map((row) => {
    const active = row.id === activeRow?.id;
    const rowShown = active ? shown : rowPlan(book, row.version);
    const size = rowSize(rowShown?.shots.length ?? 0);

    return {
      id: rowNodeId(row.id),
      type: "row",
      position: { x: row.x, y: row.y },
      width: size.width,
      height: size.height,
      measured: { width: size.width, height: size.height },
      draggable: canDrag,
      dragHandle: "[data-canvas-grip]",
      zIndex: 0,
      data: {
        kind: active ? "active" : "inactive",
        row,
        plan: rowShown,
        locked: disabled,
        canDrag,
      },
    };
  });

  if (activeRow === undefined) {
    const place = temporaryRowPlace(canvas.items);
    const size = rowSize(beats.length);

    rowNodes.push({
      id: TEMP_ROW_NODE_ID,
      type: "row",
      position: place,
      width: size.width,
      height: size.height,
      measured: { width: size.width, height: size.height },
      draggable: false,
      zIndex: 0,
      data: { kind: "temp", row: undefined, plan: shown, locked: disabled, canDrag: false },
    });
  }

  const shots: ShotNode[] = beats.map(({ start, end, shot }, i) => {
    const number = i + 1;

    const changed =
      shot.id && edit?.shotIds
        ? edit.shotIds.includes(shot.id)
        : edit?.plan.shots.length === shown.shots.length && edit.selected.includes(number);

    const active = previewing
      ? index === i
      : selection
        ? selection.selected.includes(number)
        : changed && (!updated || comparing);

    return {
      id: shotNodeId(shot.id, number),
      type: "shot",
      parentId,
      position: cutPosition(i),
      width: WIDTH,
      height: HEIGHT,
      measured: { width: WIDTH, height: HEIGHT },
      draggable: canDrag,
      dragHandle: "[data-canvas-grip]",
      zIndex: 1,
      data: {
        number,
        shot,
        start,
        end,
        active,
        changed: changed && updated && !comparing,
        editing: editing && index === i,
        locked,
        canDrag,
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
    if (item.kind === "row") return [];
    const size = itemSize(item.kind);

    return [
      {
        id: freeNodeId(item.id),
        type: "free" as const,
        position: { x: item.x, y: item.y },
        width: size.width,
        height: size.height,
        measured: { width: size.width, height: size.height },
        draggable: canDrag,
        dragHandle: "[data-canvas-grip]",
        zIndex: 1,
        data: { item, locked: disabled, canDrag },
      },
    ];
  });

  return { nodes: [...rowNodes, ...shots, ...freeNodes], shots };
}
