import {
  anchorFor,
  bindPoint,
  figureBounds,
  resolveConnector,
  snapRect,
} from "../../../../../src/core/figureGeometry.ts";
import {
  targetKey,
  type BindLookup,
  type FigureGeom,
  type FrameSpace,
  type GeomBinding,
  type GeomTerminal,
  type Guide,
  type Point,
  type Rect,
} from "../../../../../src/core/figureModel.ts";
import { insideOutline, type Measure } from "../../../../../src/core/figureOutline.ts";
import { SNAP_DISTANCE, type Modifiers } from "./figure-input.ts";

const KEEP_VISIBLE = 0.1;

export interface MoveInput {
  /** The moving figures as they were at the press. */
  readonly figures: readonly FigureGeom[];
  readonly delta: Point;
  readonly mods: Modifiers;
  readonly snapping: boolean;
  readonly scale: number;
  readonly others: readonly Rect[];
  readonly frame: FrameSpace | undefined;
  readonly lookup: BindLookup;
  /** Target keys of other selected items; they move along, or Alt copies them. */
  readonly items: ReadonlySet<string>;
  /** Original id → copy id for figures and items; Alt duplicates with these ids. */
  readonly copies: ReadonlyMap<string, string>;
  readonly measure?: Measure;
}

export interface MoveResult {
  readonly figures: readonly FigureGeom[];
  readonly delta: Point;
  readonly guides: readonly Guide[];
  readonly duplicated: boolean;
}

const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });

export function unionBounds(rects: readonly Rect[]): Rect | undefined {
  if (rects.length === 0) return undefined;
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.w));
  const bottom = Math.max(...rects.map((r) => r.y + r.h));

  return { x, y, w: right - x, h: bottom - y };
}

/** With Shift, the axis the drag doesn't follow; it stays put and doesn't snap. */
function lockedAxis(delta: Point, mods: Modifiers): "x" | "y" | undefined {
  if (!mods.shift) return undefined;

  return Math.abs(delta.x) >= Math.abs(delta.y) ? "y" : "x";
}

function lockAxis(delta: Point, locked: "x" | "y" | undefined): Point {
  if (locked === undefined) return delta;

  return locked === "y" ? { x: delta.x, y: 0 } : { x: 0, y: delta.y };
}

/** How far one figure may move along an axis and keep a tenth of itself in the frame. */
function visibleRange(origin: number, size: number, room: number): readonly [number, number] {
  return [-(1 - KEEP_VISIBLE) * size - origin, room - KEEP_VISIBLE * size - origin];
}

/**
 * One delta for the whole group that keeps every member visible. When no delta can (members
 * already far apart outside the frame), the group's bounds decide instead.
 */
function keepVisible(
  value: number,
  boxes: readonly (readonly [origin: number, size: number])[],
  union: readonly [origin: number, size: number],
  room: number,
): number {
  const ranges = boxes.map(([origin, size]) => visibleRange(origin, size, room));
  const least = Math.max(...ranges.map(([low]) => low));
  const most = Math.min(...ranges.map(([, high]) => high));
  const [low, high] = least <= most ? [least, most] : visibleRange(...union, room);

  return Math.min(high, Math.max(low, value));
}

function keepInFrame(delta: Point, boxes: readonly Rect[], union: Rect, frame: FrameSpace): Point {
  return {
    x: keepVisible(
      delta.x,
      boxes.map((box) => [box.x, box.w] as const),
      [union.x, union.w],
      frame.width,
    ),
    y: keepVisible(
      delta.y,
      boxes.map((box) => [box.y, box.h] as const),
      [union.y, union.h],
      frame.height,
    ),
  };
}

interface TerminalMove {
  readonly delta: Point;
  readonly lookup: BindLookup;
  readonly moving: ReadonlySet<string>;
  readonly copies: ReadonlyMap<string, string> | undefined;
}

function retarget(bind: GeomBinding, copies: ReadonlyMap<string, string> | undefined): GeomBinding {
  if (copies === undefined || !("item" in bind.target)) return bind;
  const copy = copies.get(bind.target.item);

  return copy === undefined ? bind : { ...bind, target: { item: copy } };
}

function moveTerminal(terminal: GeomTerminal, visible: Point, move: TerminalMove): GeomTerminal {
  const { delta, lookup, moving, copies } = move;
  const point = add(terminal.point, delta);

  if (terminal.bind === undefined) return { point };

  if (moving.has(targetKey(terminal.bind.target)))
    return { point, bind: retarget(terminal.bind, copies) };

  const box = lookup(terminal.bind.target);

  if (box === undefined) return { point: add(visible, delta) };
  const aim = add(bindPoint(box, terminal.bind.anchor), delta);

  if (!insideOutline(box, aim, 0)) return { point: add(visible, delta) };

  return { point, bind: { ...terminal.bind, anchor: anchorFor(box, aim) } };
}

export function translateFigure(geom: FigureGeom, move: TerminalMove): FigureGeom {
  const id = move.copies?.get(geom.id) ?? geom.id;

  if (geom.kind !== "arrow" && geom.kind !== "line")
    return { ...geom, id, x: geom.x + move.delta.x, y: geom.y + move.delta.y };

  const visible = resolveConnector(geom, move.lookup);

  return {
    ...geom,
    id,
    start: moveTerminal(geom.start, visible.start, move),
    end: moveTerminal(geom.end, visible.end, move),
  };
}

export function moveFigures(input: MoveInput): MoveResult {
  const { figures, lookup, frame, scale, measure } = input;
  const duplicated = input.mods.alt;
  const boxes = figures.map((geom) => figureBounds(geom, lookup, measure));
  const bounds = unionBounds(boxes);
  const locked = lockedAxis(input.delta, input.mods);
  let delta = lockAxis(input.delta, locked);
  let guides: readonly Guide[] = [];

  if (bounds !== undefined && input.snapping !== input.mods.mod) {
    const moved = { ...bounds, x: bounds.x + delta.x, y: bounds.y + delta.y };
    const snap = snapRect(moved, input.others, SNAP_DISTANCE / scale);

    delta = {
      x: delta.x + (locked === "x" ? 0 : snap.dx),
      y: delta.y + (locked === "y" ? 0 : snap.dy),
    };

    guides = snap.guides.filter((guide) => guide.axis !== locked);
  }

  if (bounds !== undefined && frame !== undefined) delta = keepInFrame(delta, boxes, bounds, frame);

  const moving = new Set([...figures.map((geom) => targetKey({ item: geom.id })), ...input.items]);
  const move = { delta, lookup, moving, copies: duplicated ? input.copies : undefined };

  return {
    figures: figures.map((geom) => translateFigure(geom, move)),
    delta,
    guides,
    duplicated,
  };
}
