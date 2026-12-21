import {
  angleSnap,
  connectorBend,
  resolveConnector,
} from "../../../../../src/core/figureGeometry.ts";
import type {
  BindBox,
  BindLookup,
  ConnectorGeom,
  GeomTerminal,
  Point,
} from "../../../../../src/core/figureModel.ts";
import { aimPoint, bindTerminal, targetUnder, trackAim, type AimState } from "./figure-bind.ts";
import { STRAIGHTEN_DISTANCE, type Modifiers } from "./figure-input.ts";

const ANGLE_STEP = 15;

export type ConnectorEnd = "start" | "end";

export interface EndDrag {
  readonly geom: ConnectorGeom;
  readonly which: ConnectorEnd;
  readonly point: Point;
  readonly screen: Point;
  readonly time: number;
  readonly mods: Modifiers;
  readonly scale: number;
  readonly boxes: readonly BindBox[];
  readonly lookup: BindLookup;
  readonly aim: AimState;
}

export interface EndStep {
  readonly geom: ConnectorGeom;
  readonly aim: AimState;
  readonly highlight: BindBox | undefined;
}

export function dragConnectorEnd(drag: EndDrag): EndStep {
  const { geom, which, mods, scale } = drag;
  const other = aimPoint(which === "start" ? geom.end : geom.start, drag.lookup);
  const point = mods.shift ? angleSnap(other, drag.point, ANGLE_STEP) : drag.point;

  const box = geom.kind === "arrow" ? targetUnder(point, drag.boxes, scale, mods) : undefined;

  const aim = trackAim(drag.aim, box, drag.screen, drag.time);

  const terminal: GeomTerminal = bindTerminal(point, box, {
    exact: mods.alt,
    precise: aim.precise,
    scale,
  });

  return {
    geom: which === "start" ? { ...geom, start: terminal } : { ...geom, end: terminal },
    aim,
    highlight: box,
  };
}

/** `handle` is where the middle handle was dragged to; near the chord the connector straightens. */
export function bendConnector(
  geom: ConnectorGeom,
  handle: Point,
  scale: number,
  lookup: BindLookup,
): ConnectorGeom {
  const bend = connectorBend(aimPoint(geom.start, lookup), aimPoint(geom.end, lookup), handle);

  return { ...geom, bend: Math.abs(bend) < STRAIGHTEN_DISTANCE / scale ? 0 : bend };
}

/** Bound ends keep their last visible point, so the arrow stays put if the target goes away. */
const settleEnd = (terminal: GeomTerminal, point: Point): GeomTerminal =>
  terminal.bind === undefined ? terminal : { ...terminal, point };

export function settleConnector(geom: ConnectorGeom, lookup: BindLookup): ConnectorGeom {
  if (geom.start.bind === undefined && geom.end.bind === undefined) return geom;
  const visible = resolveConnector(geom, lookup);

  return {
    ...geom,
    start: settleEnd(geom.start, visible.start),
    end: settleEnd(geom.end, visible.end),
  };
}
