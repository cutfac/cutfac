import { Result, Schema } from "effect";

import type { CanvasEditOp, FigureInput, TerminalInput } from "./canvasEditOps.ts";
import { CanvasFigure, FigureText } from "./canvasFigure.ts";
import { canvasLookup } from "./canvasLayout.ts";
import { canvasFigureToGeom, geomToCanvasFigure } from "./figureAdapt.ts";
import { figureBounds, freezeBindings, resolveConnector } from "./figureGeometry.ts";
import {
  DEFAULT_FIGURE_STYLE,
  targetKey,
  type BindLookup,
  type FigureGeom,
  type GeomTerminal,
  type Point,
} from "./figureModel.ts";
import type { Planning } from "./planning.ts";
import type { CanvasItem, CanvasRefusal } from "./planningCanvas.ts";

const refuse = (message: string) => Result.fail({ conflict: false, message });

const validText = Schema.is(FigureText);

const isItemId = Schema.is(Schema.String);

const same = Schema.toEquivalence(CanvasFigure);

function terminal(
  input: TerminalInput,
  lookup: BindLookup,
): Result.Result<GeomTerminal, CanvasRefusal> {
  if (input.to === undefined) return Result.succeed({ point: input });
  const { to, at } = input;
  const target = isItemId(to) ? { item: to } : to;

  if (lookup(target) === undefined)
    return refuse(
      `Cannot bind an arrow to ${JSON.stringify(to)}. Use a note, reference, loose cut, rect, ellipse or text id already on the canvas, or {row, cut} with a shot id from that row.`,
    );

  return Result.succeed({
    point: { x: input.x ?? 0, y: input.y ?? 0 },
    bind: { target, ...(at !== undefined && { anchor: at }) },
  });
}

function withoutBlankLabel(geom: FigureGeom): FigureGeom {
  if (geom.kind === "text" || geom.kind === "line" || geom.text?.trim() !== "") return geom;
  const { text: _, ...rest } = geom;

  return rest;
}

function stored(input: FigureGeom, lookup: BindLookup): CanvasFigure {
  const geom = withoutBlankLabel(input);

  if (geom.kind !== "arrow") return geomToCanvasFigure(geom);
  const visible = resolveConnector(geom, lookup);

  return geomToCanvasFigure({
    ...geom,
    start: geom.start.bind === undefined ? geom.start : { ...geom.start, point: visible.start },
    end: geom.end.bind === undefined ? geom.end : { ...geom.end, point: visible.end },
  });
}

export function resolvedFigure(item: CanvasFigure, lookup: BindLookup) {
  return stored(canvasFigureToGeom(item), lookup);
}

function compareEnd(existing: GeomTerminal, added: GeomTerminal): GeomTerminal {
  // A bound end's point is only a fallback. Free ends can lose precision on the relative round trip.
  const dx = existing.point.x - added.point.x;
  const dy = existing.point.y - added.point.y;

  return existing.bind !== undefined || Math.hypot(dx, dy) < 1e-9
    ? { ...existing, point: added.point }
    : existing;
}

export function matchesFigure(existing: CanvasFigure, added: CanvasFigure) {
  const a = canvasFigureToGeom(existing);
  const b = canvasFigureToGeom(added);

  if (a.kind !== "arrow" || b.kind !== "arrow") return same(geomToCanvasFigure(a), added);

  if (a.motion !== b.motion) return false;

  const aligned = { ...a, start: compareEnd(a.start, b.start), end: compareEnd(a.end, b.end) };

  return same(geomToCanvasFigure(aligned), geomToCanvasFigure(b));
}

export function addFigure(
  id: string,
  input: FigureInput,
  lookup: BindLookup,
): Result.Result<CanvasFigure, CanvasRefusal> {
  if (input.kind === "text" && input.text.trim() === "")
    return refuse("Give a text figure non-empty text.");

  if (input.kind !== "arrow" && input.kind !== "line")
    return Result.succeed(stored(canvasFigureToGeom({ ...input, id }), lookup));

  const start = terminal(input.start, lookup);

  if (Result.isFailure(start)) return Result.fail(start.failure);
  const end = terminal(input.end, lookup);

  if (Result.isFailure(end)) return Result.fail(end.failure);

  return Result.succeed(
    stored(
      {
        id,
        kind: input.kind,
        style: {
          color: input.color ?? DEFAULT_FIGURE_STYLE.color,
          size: input.size ?? DEFAULT_FIGURE_STYLE.size,
          fill: "none",
        },
        start: start.success,
        end: end.success,
        bend: input.bend ?? 0,
        ...(input.kind === "arrow" && input.text !== undefined && { text: input.text }),
        ...(input.kind === "arrow" && input.motion !== undefined && { motion: input.motion }),
      },
      lookup,
    ),
  );
}

function move(geom: FigureGeom, point: Point, lookup: BindLookup): FigureGeom {
  if (geom.kind !== "arrow" && geom.kind !== "line") return { ...geom, x: point.x, y: point.y };

  const bounds = figureBounds(geom, lookup);
  const dx = point.x - bounds.x;
  const dy = point.y - bounds.y;

  const shift = (end: GeomTerminal) =>
    end.bind === undefined ? { point: { x: end.point.x + dx, y: end.point.y + dy } } : end;

  return { ...geom, start: shift(geom.start), end: shift(geom.end) };
}

export function editFigure(
  item: CanvasFigure,
  op: Exclude<CanvasEditOp, { op: "add" | "remove" | "cut" }>,
  lookup: BindLookup,
): Result.Result<CanvasFigure, CanvasRefusal> {
  const geom = canvasFigureToGeom(item);
  const save = (next: FigureGeom) => Result.succeed(stored(next, lookup));

  switch (op.op) {
    case "move":
      return save(move(geom, op, lookup));
    case "resize":
      if (geom.kind === "arrow" || geom.kind === "line")
        return refuse(`Use connect to change the ends of ${item.id} instead of resizing it.`);

      if (geom.kind === "text") return save({ ...geom, w: op.w });

      if (op.h === undefined) return refuse(`Give both w and h to resize ${item.id}.`);

      return save({ ...geom, w: op.w, h: op.h });
    case "write":
      if (geom.kind === "line") return refuse("Lines have no label. Add text or use an arrow.");

      if (geom.kind === "text" && op.text.trim() === "")
        return refuse("Give a text figure non-empty text, or use remove to delete it.");

      if (!validText(op.text)) return refuse("Keep figure text to 2000 characters or fewer.");

      return save({ ...geom, text: op.text });
    case "style": {
      const { op: _, id: __, motion, ...patch } = op;
      const style = { ...geom.style, ...patch };

      if (motion !== undefined && geom.kind !== "arrow")
        return refuse("Only arrows support a motion tag.");

      if (op.fill !== undefined && geom.kind !== "rect" && geom.kind !== "ellipse")
        return refuse("Only a rect or ellipse can have a fill.");

      if (geom.kind === "arrow" && motion !== undefined) {
        const { motion: _previous, ...arrow } = geom;

        return save({ ...arrow, style, ...(motion !== null && { motion }) });
      }

      return save({ ...geom, style });
    }

    case "connect": {
      if (geom.kind !== "arrow" && geom.kind !== "line")
        return refuse(`Use connect only on an arrow or line, not ${item.id}.`);

      if (geom.kind === "line" && (op.start?.to !== undefined || op.end?.to !== undefined))
        return refuse("Lines cannot bind. Give x and y for each end or draw an arrow.");

      const start =
        op.start === undefined ? Result.succeed(geom.start) : terminal(op.start, lookup);

      if (Result.isFailure(start)) return Result.fail(start.failure);
      const end = op.end === undefined ? Result.succeed(geom.end) : terminal(op.end, lookup);

      if (Result.isFailure(end)) return Result.fail(end.failure);

      return save({ ...geom, start: start.success, end: end.success, bend: op.bend ?? geom.bend });
    }
  }
}

export function frozenArrows(
  items: readonly CanvasItem[],
  removed: readonly string[],
  lookup: BindLookup,
): readonly CanvasFigure[] {
  const arrows = items.flatMap((item) => (item.kind === "arrow" ? [canvasFigureToGeom(item)] : []));
  const keys = new Set(removed.map((item) => targetKey({ item })));

  return freezeBindings(arrows, keys, lookup).map((geom) => stored(geom, lookup));
}

/**
 * An arrow end bound to something this write took away freezes where it last pointed: a cut that
 * left its row, an item that was removed, or a missing item an arrow put by this write names. A
 * moved cut only refreshes the fallback, not the arrow revision.
 */
export function syncRowBindings(before: Planning, next: Planning): Planning {
  const canvas = next.canvas;

  if (canvas === undefined) return next;

  if (canvas === before.canvas && next.drafts === before.drafts) return next;
  const prior = before.canvas?.items ?? [];
  const displayed = canvasLookup(prior, before);
  const saved = canvasLookup(prior, { ...before, drafts: [] });
  const previous: BindLookup = (target) => displayed(target) ?? saved(target);
  const current = canvasLookup(canvas.items, next);
  const earlier = new Map(prior.map((item) => [item.id, item]));
  const changed = new Map<string, CanvasFigure>();

  for (const item of canvas.items) {
    if (item.kind !== "arrow") continue;
    const lost = new Set<string>();
    const written = earlier.get(item.id) !== item;
    let moved = false;

    for (const { bind } of [item.start, item.end]) {
      if (bind === undefined) continue;

      if (isItemId(bind.to)) {
        const target = { item: bind.to };
        const gone = current(target) === undefined;

        if (gone && (written || previous(target) !== undefined)) lost.add(targetKey(target));
        continue;
      }

      const old = previous(bind.to);

      if (old === undefined) continue;
      const live = current(bind.to);

      if (live === undefined) lost.add(targetKey(bind.to));
      else if (old.x !== live.x || old.y !== live.y) moved = true;
    }

    if (!moved && lost.size === 0) continue;
    const geom = canvasFigureToGeom(item);
    const [frozen] = freezeBindings([geom], lost, previous);

    changed.set(item.id, {
      ...item,
      ...stored(frozen ?? geom, current),
      ...(frozen !== undefined && { rev: (before.revision ?? 0) + 1 }),
    });
  }

  if (changed.size === 0) return next;
  const items = canvas.items.map((item) => changed.get(item.id) ?? item);

  return { ...next, canvas: { ...canvas, items } };
}
