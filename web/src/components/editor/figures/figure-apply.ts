import {
  FIGURE_FONT,
  type BindBox,
  type FigureGeom,
  type Point,
} from "../../../../../src/core/figureModel.ts";
import type { CanvasItem, CanvasOp } from "../../../../../src/core/planningCanvas.ts";
import { duplicateItems } from "./figure-clipboard.ts";
import { canvasPutOps, cutFiguresAfter } from "./figure-commit.ts";
import type { FigureGestureContext } from "./figure-contract.ts";
import { figureEngine, overlay } from "./figure-engine.ts";
import { figureBoxes, layered, lookupOf } from "./figure-resolve.ts";
import type { GestureSpace, ItemChange, Outcome } from "./figure-session.ts";
import { LINE_HEIGHT, figureMeasure } from "./figure-text.ts";
import { figureTools, styleForSpace } from "./figure-tools.ts";
import { selectWhenSaved, writeCanvas, writeCut } from "./figure-write.ts";

type Frames = Pick<Window, "requestAnimationFrame">;

export function newFigureId(space: GestureSpace): string {
  if (space.key.kind === "canvas") return crypto.randomUUID();
  const taken = new Set(space.figures.map((geom) => geom.id));
  let id = crypto.randomUUID().slice(0, 8);

  while (taken.has(id)) id = crypto.randomUUID().slice(0, 8);

  return id;
}

const shifted = (box: BindBox, item: string, change: ItemChange): BindBox => ({
  ...box,
  target: { item },
  x: box.x + change.dx,
  y: box.y + change.dy,
});

function lookupAfter(
  space: GestureSpace,
  figures: readonly FigureGeom[],
  items: ItemChange | undefined,
) {
  const targets = space.targets.flatMap((box) => {
    const id = "item" in box.target ? box.target.item : undefined;

    if (items === undefined || id === undefined || !items.ids.includes(id)) return [box];
    const copy = items.copies?.get(id);

    return copy === undefined ? [shifted(box, id, items)] : [box, shifted(box, copy, items)];
  });

  const after = layered(space.figures, [overlay(space.key, { figures })]);

  return lookupOf([...targets, ...figureBoxes(after, figureMeasure)]);
}

function pressed(space: GestureSpace, ids: readonly string[]): CanvasItem[] {
  return ids.flatMap((id) => space.items.get(id) ?? []);
}

/** Moves the selected items, each against its revision at the press. */
function itemMoves(space: GestureSpace, { ids, dx, dy }: ItemChange): CanvasOp[] {
  return pressed(space, ids).map((item) => ({
    op: "move",
    id: item.id,
    x: Math.round(item.x + dx),
    y: Math.round(item.y + dy),
    expected: { rev: item.rev ?? 0 },
  }));
}

/** Alt copies of the selected items, under the ids the copied arrows already bind to. */
function itemCopies(
  space: GestureSpace,
  { ids, dx, dy }: ItemChange,
  copies: ReadonlyMap<string, string>,
): CanvasOp[] {
  const made = duplicateItems(pressed(space, ids), { x: Math.round(dx), y: Math.round(dy) });
  const chosen = new Map([...made.ids].map(([source, copy]) => [copy, copies.get(source) ?? copy]));

  return made.items.map((item) => ({
    op: "put",
    item: { ...item, id: chosen.get(item.id) ?? item.id },
    expected: { absent: true },
  }));
}

function itemOps(space: GestureSpace, items: ItemChange | undefined): CanvasOp[] {
  if (items === undefined) return [];

  return items.copies === undefined
    ? itemMoves(space, items)
    : itemCopies(space, items, items.copies);
}

/**
 * Writes one gesture's figures; resolves whether it was applied. Revisions come from the space as
 * it was at the press, so a figure changed or removed since then refuses the write.
 */
function write(
  ctx: FigureGestureContext,
  space: GestureSpace,
  figures: readonly FigureGeom[],
  items: ItemChange | undefined,
  view: Frames,
): Promise<boolean> {
  const lookup = lookupAfter(space, figures, items);

  if (space.key.kind === "canvas")
    return writeCanvas(ctx, [
      ...canvasPutOps(figures, space.stored, lookup),
      ...itemOps(space, items),
    ]);

  const { frame } = space;

  if (frame === undefined) return Promise.resolve(false);

  const update = cutFiguresAfter({
    figures,
    existing: new Set(space.figures.map((geom) => geom.id)),
    removed: new Set(),
    frame,
    lookup,
  });

  const saved = writeCut(ctx, space.key.shotId, update);

  if (saved) view.requestAnimationFrame(figureEngine.hold(overlay(space.key, { figures })));

  return Promise.resolve(saved);
}

export function applyOutcome(
  outcome: Outcome,
  space: GestureSpace,
  ctx: FigureGestureContext,
  view: Frames,
): void {
  switch (outcome.kind) {
    case "none":
      return;
    case "select":
      ctx.select(outcome.ids, outcome.mode, space.key);

      return;
    case "create": {
      const { locked } = figureTools.get();
      const saved = write(ctx, space, [outcome.geom], undefined, view);

      if (!locked) {
        figureTools.set({ tool: undefined });
        selectWhenSaved(saved, [outcome.geom.id], "replace", space.key);
      }

      return;
    }

    case "text":
      startText(space, outcome.at);

      return;
    case "change": {
      const saved = write(ctx, space, outcome.figures, outcome.items, view);

      if (outcome.select !== undefined)
        selectWhenSaved(saved, outcome.select, "replace", space.key);
    }
  }
}

export function startText(space: GestureSpace, at: Point): void {
  const tools = figureTools.get();
  const { locked } = tools;
  const style = styleForSpace(tools, space.key.kind);
  const id = newFigureId(space);
  const y = at.y - (FIGURE_FONT[style.size] * LINE_HEIGHT) / 2;
  const geom: FigureGeom = { id, kind: "text", x: at.x, y, text: "", style };

  figureEngine.setDraft({ space: space.key, geom });
  figureTools.set({ editing: { space: space.key, id }, ...(!locked && { tool: undefined }) });
}
