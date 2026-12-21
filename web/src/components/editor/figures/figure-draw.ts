import { angleSnap } from "../../../../../src/core/figureGeometry.ts";
import type {
  BindBox,
  FigureGeom,
  FigureStyle,
  FrameSpace,
  GeomTerminal,
  Point,
  Rect,
} from "../../../../../src/core/figureModel.ts";
import { IDLE_AIM, bindTerminal, targetUnder, trackAim, type AimState } from "./figure-bind.ts";
import { pastThreshold, type Modifiers } from "./figure-input.ts";
import type { DrawTool } from "./figure-tools.ts";

export const CANVAS_DEFAULT_BOX = { w: 160, h: 120 };

const CUT_DEFAULT_BOX = 0.3;

const ANGLE_STEP = 15;

export interface DrawSpace {
  readonly scale: number;
  readonly frame: FrameSpace | undefined;
  /** Targets an arrow end may bind to in this space. */
  readonly boxes: readonly BindBox[];
}

export interface DrawSample {
  readonly point: Point;
  readonly screen: Point;
  readonly mods: Modifiers;
  readonly time: number;
}

export interface DrawState {
  readonly tool: Exclude<DrawTool, "text">;
  readonly id: string;
  readonly style: FigureStyle;
  readonly start: Point;
  readonly origin: Point;
  readonly startBox: BindBox | undefined;
  readonly dragging: boolean;
  readonly aim: AimState;
}

export interface DrawStep {
  readonly state: DrawState;
  readonly geom: FigureGeom | undefined;
  readonly highlight: BindBox | undefined;
}

export function beginDraw(
  tool: DrawState["tool"],
  id: string,
  style: FigureStyle,
  press: DrawSample,
  space: DrawSpace,
): DrawState {
  const startBox =
    tool === "arrow" ? targetUnder(press.point, space.boxes, space.scale, press.mods) : undefined;

  return {
    tool,
    id,
    style,
    start: press.point,
    origin: press.screen,
    startBox,
    dragging: false,
    aim: IDLE_AIM,
  };
}

export function dragRect(start: Point, current: Point, mods: Modifiers): Rect {
  let dx = current.x - start.x;
  let dy = current.y - start.y;

  if (mods.shift) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    dx = (dx < 0 ? -1 : 1) * side;
    dy = (dy < 0 ? -1 : 1) * side;
  }

  const w = Math.max(1, Math.abs(dx) * (mods.alt ? 2 : 1));
  const h = Math.max(1, Math.abs(dy) * (mods.alt ? 2 : 1));

  if (mods.alt) return { x: start.x - w / 2, y: start.y - h / 2, w, h };

  return { x: Math.min(start.x, start.x + dx), y: Math.min(start.y, start.y + dy), w, h };
}

export function defaultBox(center: Point, frame: FrameSpace | undefined): Rect {
  const w = frame === undefined ? CANVAS_DEFAULT_BOX.w : frame.width * CUT_DEFAULT_BOX;
  const h = frame === undefined ? CANVAS_DEFAULT_BOX.h : frame.height * CUT_DEFAULT_BOX;

  return { x: center.x - w / 2, y: center.y - h / 2, w, h };
}

function startTerminal(state: DrawState, mods: Modifiers, scale: number): GeomTerminal {
  if (state.tool !== "arrow" || mods.mod) return { point: state.start };

  return bindTerminal(state.start, state.startBox, { exact: mods.alt, precise: false, scale });
}

export function stepDraw(state: DrawState, sample: DrawSample, space: DrawSpace): DrawStep {
  const dragging = state.dragging || pastThreshold(state.origin, sample.screen);
  const next = { ...state, dragging };

  if (!dragging) return { state: next, geom: undefined, highlight: undefined };
  const { id, style, start, tool } = state;

  if (tool === "rect" || tool === "ellipse")
    return {
      state: next,
      geom: { id, kind: tool, style, ...dragRect(start, sample.point, sample.mods) },
      highlight: undefined,
    };

  const end = sample.mods.shift ? angleSnap(start, sample.point, ANGLE_STEP) : sample.point;

  const box =
    tool === "arrow" ? targetUnder(end, space.boxes, space.scale, sample.mods) : undefined;

  const aim = trackAim(state.aim, box, sample.screen, sample.time);

  return {
    state: { ...next, aim },
    geom: {
      id,
      kind: tool,
      style,
      bend: 0,
      start: startTerminal(state, sample.mods, space.scale),
      end: bindTerminal(end, box, {
        exact: sample.mods.alt,
        precise: aim.precise,
        scale: space.scale,
      }),
    },
    highlight: box,
  };
}

/** The figure a release creates: a click gives rectangles a default size and connectors nothing. */
export function finishDraw(
  state: DrawState,
  sample: DrawSample,
  space: DrawSpace,
): FigureGeom | undefined {
  const step = stepDraw(state, sample, space);

  if (step.geom !== undefined) return step.geom;

  if (state.tool === "rect" || state.tool === "ellipse")
    return {
      id: state.id,
      kind: state.tool,
      style: state.style,
      ...defaultBox(state.start, space.frame),
    };

  return undefined;
}
