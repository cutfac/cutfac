import { Option, Schema } from "effect";

import { isFigure, type CanvasFigure } from "../../../../../src/core/canvasFigure.ts";
import { CutFigures, type CutFigure } from "../../../../../src/core/cutFigure.ts";
import {
  canvasFigureToGeom,
  cutFigureToGeom,
  geomToCanvasFigure,
  geomToCutFigure,
} from "../../../../../src/core/figureAdapt.ts";
import { freezeBindings } from "../../../../../src/core/figureGeometry.ts";
import {
  DEFAULT_FIGURE_STYLE,
  targetKey,
  type ArrowMotion,
  type BindLookup,
  type FigureStyle,
  type FrameSpace,
  type Point,
  type Rect,
} from "../../../../../src/core/figureModel.ts";
import {
  MAX_CANVAS_ITEMS,
  type CanvasItem,
  type CanvasOp,
} from "../../../../../src/core/planningCanvas.ts";
import type { StorySelection } from "../../../lib/story-machine.ts";
import type { Concept } from "../../../lib/storyboard.ts";
import {
  copyCanvas,
  copyCut,
  pasteCanvas,
  pasteCut,
  retainedCutFigures,
  type FigureClipboard,
} from "./figure-clipboard.ts";
import { MAX_CUT_FIGURES } from "./figure-commit.ts";
import type { CanvasCommit, ShotFiguresUpdate } from "./figure-contract.ts";
import { NO_MODIFIERS } from "./figure-input.ts";
import { moveFigures, translateFigure } from "./figure-move.ts";
import { figureBoxes, lookupOf } from "./figure-resolve.ts";
import { cutFigureTarget, cutFrame } from "./figure-targets.ts";
import { figureMeasure } from "./figure-text.ts";
import type { FigureEditing } from "./figure-tools.ts";

export type Order = "sendBackward" | "bringForward" | "sendToBack" | "bringToFront";

interface Commands {
  items: readonly CanvasItem[];
  selection: StorySelection;
  select: (selection: StorySelection | undefined) => void;
  plan: Concept | undefined;
  locked: boolean;
  layoutLocked: boolean;
  lookup: BindLookup;
  visible: () => Rect;
  notify: (reason: "canvasFull" | "cutFull" | "cutLocked" | "cutBounds") => void;
  commitCanvas: CanvasCommit;
  updateShot: ShotFiguresUpdate;
}

function removeItems(
  items: readonly CanvasItem[],
  selected: readonly CanvasItem[],
  lookup: BindLookup,
) {
  const removed = new Set(selected.map(({ id }) => targetKey({ item: id })));
  const keep = new Map<string, number>();

  const figures = items.flatMap((item) => {
    if (item.kind !== "arrow" || removed.has(targetKey({ item: item.id }))) return [];
    keep.set(item.id, item.rev ?? 0);

    return [canvasFigureToGeom(item)];
  });

  const ops = freezeBindings(figures, removed, lookup).map((geom): CanvasOp => ({
    op: "put",
    item: geomToCanvasFigure(geom),
    expected: { rev: keep.get(geom.id)! },
  }));

  for (const item of selected)
    ops.push({ op: "remove", id: item.id, expected: { rev: item.rev ?? 0 } });

  return ops;
}

/** Each index addresses the array after all preceding moves. Move the leading edge first. */
function reorder<T extends { readonly id: string }>(
  items: readonly T[],
  ids: ReadonlySet<string>,
  order: Order,
  inLayer: (item: T) => boolean,
  onMove?: (item: T, index: number) => void,
) {
  const forward = order === "bringForward" || order === "bringToFront";
  const all = order === "bringToFront" || order === "sendToBack";
  const step = forward ? 1 : -1;
  const next = items.slice();

  for (const item of forward ? items.toReversed() : items) {
    if (!ids.has(item.id) || !inLayer(item)) continue;
    const from = next.indexOf(item);
    let to = from;

    for (let i = from + step; i >= 0 && i < next.length; i += step) {
      const neighbor = next[i]!;

      if (!inLayer(neighbor) || ids.has(neighbor.id)) continue;
      to = i;

      if (!all) break;
    }

    if (from === to) continue;
    next.splice(from, 1);
    next.splice(to, 0, item);
    onMove?.(item, to);
  }

  return next;
}

function changesStyle(item: CanvasFigure | CutFigure, { color, size, fill }: Partial<FigureStyle>) {
  return (
    (color !== undefined && color !== (item.color ?? DEFAULT_FIGURE_STYLE.color)) ||
    (size !== undefined && size !== (item.size ?? DEFAULT_FIGURE_STYLE.size)) ||
    (fill !== undefined &&
      (item.kind === "rect" || item.kind === "ellipse") &&
      fill !== (item.fill ?? DEFAULT_FIGURE_STYLE.fill))
  );
}

function styled(item: CanvasFigure, patch: Partial<FigureStyle>): CanvasFigure;
function styled(item: CutFigure, patch: Partial<FigureStyle>): CutFigure;
function styled(item: CanvasFigure | CutFigure, patch: Partial<FigureStyle>) {
  const { color, size, fill, ...base } = { ...item, ...patch };

  return {
    ...base,
    ...(color && color !== DEFAULT_FIGURE_STYLE.color && { color }),
    ...(size && size !== DEFAULT_FIGURE_STYLE.size && { size }),
    ...((item.kind === "rect" || item.kind === "ellipse") &&
      fill &&
      fill !== DEFAULT_FIGURE_STYLE.fill && { fill }),
  };
}

function nudgeCut(
  current: readonly CutFigure[],
  ids: ReadonlySet<string>,
  frame: FrameSpace,
  delta: Point,
) {
  const all = current.map((item) => cutFigureToGeom(item, frame));

  const moved = moveFigures({
    figures: all.filter((item) => ids.has(item.id)),
    lookup: lookupOf(figureBoxes(all, figureMeasure)),
    frame,
    delta,
    mods: NO_MODIFIERS,
    snapping: false,
    scale: 1,
    others: [],
    items: new Set(),
    copies: new Map(),
    measure: figureMeasure,
  });

  const next = new Map(moved.figures.map((item) => [item.id, geomToCutFigure(item, frame)]));

  return current.map((item) => next.get(item.id) ?? item);
}

function nudgeItems(chosen: readonly CanvasItem[], lookup: BindLookup, delta: Point): CanvasOp[] {
  const moving = new Set(chosen.map((item) => targetKey({ item: item.id })));
  const rows = new Set(chosen.flatMap((item) => (item.kind === "row" ? [item.id] : [])));

  return chosen.map((item) => {
    const { id, x, y } = item;
    const expected = { rev: item.rev ?? 0 };

    if (item.kind !== "arrow") return { op: "move", id, x: x + delta.x, y: y + delta.y, expected };
    const geom = canvasFigureToGeom(item);

    if (geom.kind === "arrow") {
      for (const { bind } of [geom.start, geom.end]) {
        if (bind && "row" in bind.target && rows.has(bind.target.row))
          moving.add(targetKey(bind.target));
      }
    }

    const moved = translateFigure(geom, { delta, lookup, moving, copies: undefined });

    return { op: "put", item: geomToCanvasFigure(moved), expected };
  });
}

const validCut = Schema.is(CutFigures);

export function figureCommands({
  items,
  selection,
  select,
  plan,
  locked,
  layoutLocked,
  lookup,
  visible,
  notify,
  commitCanvas,
  updateShot,
}: Commands) {
  const { target } = selection;

  const shotId = target?.shotIds?.[0];

  const shotIndex =
    target && target.selected.length === 1 && !selection.items.length
      ? shotId && plan
        ? plan.shots.findIndex((entry) => entry.id === shotId)
        : target.selected[0] - 1
      : -1;

  const shot = plan?.shots[shotIndex];

  const cut = shot?.id
    ? { id: shot.id, frame: cutFrame(shot), figures: shot.figures ?? [] }
    : undefined;

  const inCut = !!target?.figures;
  const ids = new Set(target?.figures ?? selection.items);
  const chosen = inCut ? [] : items.filter((item) => ids.has(item.id));
  const free = chosen.filter((item) => item.kind !== "row");
  const selected = cut?.figures.filter((figure) => ids.has(figure.id)) ?? [];
  const figures = inCut ? selected : free.filter(isFigure);
  const disabled = layoutLocked || (inCut && (locked || !cut));
  const canRemove = !disabled && (inCut ? selected.length > 0 : free.length > 0);
  const canNudge = !disabled && (inCut ? selected.length > 0 : chosen.length > 0);

  function editing(): Option.Option<FigureEditing> {
    const [figure] = figures;

    if (disabled || ids.size !== 1 || !figure || figure.kind === "line" || (!inCut && target))
      return Option.none();

    return Option.some({
      id: figure.id,
      space: cut ? { kind: "cut", shotId: cut.id } : { kind: "canvas" },
    });
  }

  function changeCut(
    update: (current: readonly CutFigure[]) => readonly CutFigure[],
    pick?: readonly string[],
  ) {
    if (!cut || !plan || !shot || layoutLocked) return false;
    let next: readonly CutFigure[] | undefined;

    const saved =
      !locked &&
      updateShot(cut.id, (current) => {
        const result = update(current);
        const count = result.length;

        if (!validCut(result)) {
          notify(count > MAX_CUT_FIGURES ? "cutFull" : "cutBounds");

          return current;
        }

        next = result;

        return result;
      });

    if (!saved) notify("cutLocked");

    if (!saved || !next) return false;

    if (!pick) return true;
    const shots = plan.shots.with(shotIndex, { ...shot, figures: next });
    const choice = cutFigureTarget({ ...plan, shots }, cut.id, pick);

    select(Option.isSome(choice) ? { items: [], target: choice.value } : undefined);

    return true;
  }

  function remove() {
    if (!canRemove) return;

    if (cut) {
      changeCut(
        (current) =>
          retainedCutFigures(
            current,
            current.filter((item) => !ids.has(item.id)),
            cut.frame,
          ),
        [],
      );
    } else {
      void commitCanvas(removeItems(items, free, lookup));
    }
  }

  function nudge(delta: Point) {
    if (!canNudge) return;

    if (cut) changeCut((current) => nudgeCut(current, ids, cut.frame, delta));
    else void commitCanvas(nudgeItems(chosen, lookup, delta));
  }

  function style(patch: Partial<FigureStyle>) {
    if (disabled || !figures.length) return;

    if (cut) {
      if (!selected.some((item) => changesStyle(item, patch))) return;
      changeCut((current) =>
        current.map((item) =>
          ids.has(item.id) && changesStyle(item, patch) ? styled(item, patch) : item,
        ),
      );
    } else {
      const ops: CanvasOp[] = [];

      for (const item of free) {
        if (isFigure(item) && changesStyle(item, patch))
          ops.push({ op: "put", item: styled(item, patch), expected: { rev: item.rev ?? 0 } });
      }

      if (ops.length) void commitCanvas(ops);
    }
  }

  function motion(value: ArrowMotion | undefined) {
    if (disabled || !figures.length || !figures.every((item) => item.kind === "arrow")) return;

    if (inCut) {
      if (!selected.some((item) => item.kind === "arrow" && item.motion !== value)) return;

      changeCut((current) =>
        current.map((item) => {
          if (!ids.has(item.id) || item.kind !== "arrow" || item.motion === value) return item;
          const { motion: _, ...arrow } = item;

          return value === undefined ? arrow : { ...arrow, motion: value };
        }),
      );

      return;
    }

    const ops: CanvasOp[] = [];

    for (const item of free) {
      if (item.kind !== "arrow" || item.motion === value) continue;
      const { motion: _, ...arrow } = item;

      ops.push({
        op: "put",
        item: value === undefined ? arrow : { ...arrow, motion: value },
        expected: { rev: item.rev ?? 0 },
      });
    }

    if (ops.length) void commitCanvas(ops);
  }

  function order(direction: Order) {
    if (disabled || !figures.length) return;

    if (cut) {
      changeCut((current) => reorder(current, ids, direction, () => true));
    } else {
      const ops: CanvasOp[] = [];
      reorder(items, ids, direction, isFigure, (item, index) =>
        ops.push({ op: "put", item, index, expected: { rev: item.rev ?? 0 } }),
      );

      if (ops.length) void commitCanvas(ops);
    }
  }

  function copy(): Option.Option<FigureClipboard> {
    if (cut && selected.length) return Option.some(copyCut(cut.figures, selected, cut.frame));

    return free.length ? Option.some(copyCanvas(free, lookup)) : Option.none();
  }

  function selectItems(pick: readonly CanvasItem[]) {
    select({ target: undefined, items: pick.map((item) => item.id) });
  }

  function canAdd(count = 1) {
    if (items.length + count <= MAX_CANVAS_ITEMS) return true;
    notify("canvasFull");

    return false;
  }

  // Clipboard events must know synchronously whether to suppress the browser's paste.
  function paste(clipboard: FigureClipboard, isDuplicate = false) {
    if (layoutLocked || (inCut && !cut)) return;

    if (cut) {
      const copies = pasteCut(clipboard, cut.frame, isDuplicate);

      if (Option.isSome(copies)) {
        const accepted = changeCut(
          (current) => [...current, ...copies.value],
          copies.value.map((item) => item.id),
        );

        return accepted ? Promise.resolve() : undefined;
      }
    }

    const count = clipboard.space === "canvas" ? clipboard.items.length : clipboard.figures.length;

    if (!canAdd(count)) return;
    const copies = pasteCanvas(clipboard, visible(), isDuplicate);

    return commitCanvas(
      copies.map((item) => ({ op: "put", item, expected: { absent: true } })),
    ).then((saved) => {
      if (saved) selectItems(copies);
    });
  }

  function duplicate() {
    if (!canRemove) return;
    const data = copy();

    if (Option.isSome(data)) return paste(data.value, true);
  }

  return {
    figures,
    disabled,
    canAdd,
    canRemove,
    canNudge,
    editing: editing(),
    remove,
    nudge,
    order,
    style,
    motion,
    copy,
    paste,
    duplicate,
    selectAll: () => selectItems(items),
  };
}
