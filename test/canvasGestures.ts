import { canvasLookup } from "../src/core/canvasLayout.ts";
import type { CanvasFreeItem } from "../src/core/canvasPlace.ts";
import type { PlanningCanvas } from "../src/core/planningCanvas.ts";
import type { Concept } from "../src/core/storyboard.ts";
import { gripMoves } from "../web/src/components/editor/canvas-drag.ts";
import { buildCanvasNodes } from "../web/src/components/editor/canvas-nodes.ts";
import { figureCommands } from "../web/src/components/editor/figures/figure-commands.ts";
import { timeline } from "../web/src/lib/storyboard.ts";
import type { board } from "./canvasHistorySupport.ts";

type Board = ReturnType<typeof board>;

const empty: Concept = { title: "Board", why: "Why", shots: [] };

function nodesOf(canvas: PlanningCanvas) {
  return buildCanvasNodes({
    canvas,
    book: { version: 1, created: "1", versions: [], drafts: [] },
    pageKey: "v1",
    plan: empty,
    shown: empty,
    beats: timeline([]),
    editing: false,
    locked: false,
    blocked: false,
    pan: false,
    comparing: false,
    previewing: false,
    updated: false,
    compare: undefined,
    index: 0,
    selection: undefined,
    selectedItems: [],
    selectItem: () => {},
    edit: undefined,
    choose: () => {},
    cancel: () => {},
    dispatch: () => {},
    change: () => {},
    refit: () => {},
  });
}

/** The ops of dragging note `id` to `x` on the board as drawn now. */
export function grip(canvas: Board, id: string, x: number) {
  const shown = canvas.view();

  const item = shown.items.find(
    (entry): entry is CanvasFreeItem => entry.id === id && entry.kind === "note",
  );

  if (item === undefined) throw new Error(`No note ${id}`);

  return gripMoves(nodesOf(shown), item, { x, y: item.y }, []);
}

/** The ops of removing item `id` from its card on the board as drawn now. */
export function removal(canvas: Board, id: string) {
  const node = nodesOf(canvas.view()).nodes.find((entry) => entry.id.endsWith(`:${id}`));
  const ops = node !== undefined && "removeOps" in node.data ? node.data.removeOps?.() : undefined;

  if (ops === undefined) throw new Error(`No removable ${id}`);

  return ops;
}

/** The board's figure commands with `ids` selected, on the board as drawn now. */
function commands(canvas: Board, ids: readonly string[]) {
  const { items } = canvas.view();

  return figureCommands({
    items,
    selection: { items: ids, target: undefined },
    plan: undefined,
    locked: false,
    layoutLocked: false,
    lookup: canvasLookup(items),
    visible: () => ({ x: 0, y: 0, w: 500, h: 500 }),
    notify: () => {},
    select: () => {},
    commitCanvas: canvas.history.commit,
    updateShot: () => false,
  });
}

/** Styles the figures `ids` as drawn now, through the board's figure commands. */
export function style(
  canvas: Board,
  patch: Parameters<ReturnType<typeof figureCommands>["style"]>[0],
  ids: readonly string[] = ["box"],
) {
  commands(canvas, ids).style(patch);
}

/** Deletes the figures `ids` as drawn now, freezing the arrows bound to them, as Delete does. */
export function remove(canvas: Board, ids: readonly string[]) {
  commands(canvas, ids).remove();
}
