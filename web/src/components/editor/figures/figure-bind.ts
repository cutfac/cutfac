import {
  anchorFor,
  bindPoint,
  boxBindBox,
  pickBindTarget,
} from "../../../../../src/core/figureGeometry.ts";
import {
  targetKey,
  type BindBox,
  type BindLookup,
  type FigureGeom,
  type GeomTerminal,
  type Point,
} from "../../../../../src/core/figureModel.ts";
import type { Measure } from "../../../../../src/core/figureOutline.ts";
import { CENTER_SNAP, distance, type Modifiers } from "./figure-input.ts";

const SLOW_ENTRY = 0.5;

const DWELL_MS = 300;

const PICK_MARGIN = 4;

/** Tracks how the pointer reached the target under it, to tell a precise aim from a pass. */
export interface AimState {
  readonly key: string | undefined;
  readonly since: number;
  readonly precise: boolean;
  readonly last: { readonly point: Point; readonly time: number } | undefined;
}

export const IDLE_AIM: AimState = { key: undefined, since: 0, precise: false, last: undefined };

export function trackAim(
  aim: AimState,
  box: BindBox | undefined,
  screen: Point,
  time: number,
): AimState {
  const key = box === undefined ? undefined : targetKey(box.target);
  const last = { point: screen, time };

  if (key !== aim.key) {
    const elapsed = aim.last === undefined ? 0 : time - aim.last.time;

    const speed =
      aim.last === undefined || elapsed <= 0
        ? Infinity
        : distance(aim.last.point, screen) / elapsed;

    return { key, since: time, precise: key !== undefined && speed < SLOW_ENTRY, last };
  }

  return {
    ...aim,
    precise: aim.precise || (key !== undefined && time - aim.since >= DWELL_MS),
    last,
  };
}

export function bindableBoxes(
  figures: readonly FigureGeom[],
  targets: readonly BindBox[],
  exclude: ReadonlySet<string>,
  measure?: Measure,
): BindBox[] {
  const boxes = targets.filter((box) => !exclude.has(targetKey(box.target)));

  for (const geom of figures) {
    if (geom.kind === "arrow" || geom.kind === "line" || exclude.has(`item:${geom.id}`)) continue;
    boxes.push(boxBindBox(geom, measure));
  }

  return boxes;
}

export function targetUnder(
  point: Point,
  boxes: readonly BindBox[],
  scale: number,
  mods: Modifiers,
): BindBox | undefined {
  if (mods.mod) return undefined;

  return pickBindTarget(point, boxes, { margin: PICK_MARGIN / scale });
}

export function bindTerminal(
  point: Point,
  box: BindBox | undefined,
  options: { readonly exact: boolean; readonly precise: boolean; readonly scale: number },
): GeomTerminal {
  if (box === undefined) return { point };
  const { target } = box;

  if (options.exact) return { point, bind: { target, anchor: anchorFor(box, point), exact: true } };

  if (options.precise && distance(point, bindPoint(box, undefined)) > CENTER_SNAP / options.scale)
    return { point, bind: { target, anchor: anchorFor(box, point) } };

  return { point, bind: { target } };
}

export function aimPoint(terminal: GeomTerminal, lookup: BindLookup): Point {
  const box = terminal.bind === undefined ? undefined : lookup(terminal.bind.target);

  return box === undefined ? terminal.point : bindPoint(box, terminal.bind?.anchor);
}
