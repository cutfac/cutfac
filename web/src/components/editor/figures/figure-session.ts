import type { CanvasFigure } from "../../../../../src/core/canvasFigure.ts";
import { figureBounds } from "../../../../../src/core/figureGeometry.ts";
import {
  targetKey,
  type BindBox,
  type BindLookup,
  type ConnectorGeom,
  type FigureGeom,
  type FrameSpace,
  type Point,
  type Rect,
} from "../../../../../src/core/figureModel.ts";
import type { Measure } from "../../../../../src/core/figureOutline.ts";
import type { CanvasItem } from "../../../../../src/core/planningCanvas.ts";
import { IDLE_AIM, bindableBoxes, type AimState } from "./figure-bind.ts";
import { bendConnector, dragConnectorEnd, type ConnectorEnd } from "./figure-connector.ts";
import type { FigureSpaceKey, SelectMode } from "./figure-contract.ts";
import { beginDraw, finishDraw, stepDraw, type DrawState } from "./figure-draw.ts";
import { overlay, type Overlay } from "./figure-engine.ts";
import { pastThreshold, type Modifiers } from "./figure-input.ts";
import { moveFigures } from "./figure-move.ts";
import { resizeFigures, selectionBounds, type ResizeHandle } from "./figure-resize.ts";
import { figureBoxes, lookupOf } from "./figure-resolve.ts";
import { minTextWidth } from "./figure-text.ts";
import type { DrawTool } from "./figure-tools.ts";

/** One drawing surface as it was at the press: the canvas, or one cut's frame. */
export interface GestureSpace {
  readonly key: FigureSpaceKey;
  /** Screen pixels per space unit. */
  readonly scale: number;
  readonly frame: FrameSpace | undefined;
  readonly figures: readonly FigureGeom[];
  /** Notes, references and cuts on the canvas; none inside a cut. */
  readonly targets: readonly BindBox[];
  readonly stored: ReadonlyMap<string, CanvasFigure>;
  /** Every canvas item at the press, for positions and revisions; none inside a cut. */
  readonly items: ReadonlyMap<string, CanvasItem>;
  readonly toSpace: (client: Point) => Point;
}

export interface Sample {
  readonly client: Point;
  readonly mods: Modifiers;
  readonly time: number;
}

export interface GestureEnv {
  readonly snapping: boolean;
  readonly measure: Measure | undefined;
  readonly newId: () => string;
}

interface Pressed {
  readonly origin: Point;
  readonly start: Point;
}

export type Session =
  | ({ readonly kind: "draw"; readonly draw: DrawState } & Pressed)
  | ({ readonly kind: "text" } & Pressed)
  | ({
      readonly kind: "press" | "move";
      readonly id: string;
      readonly wasSelected: boolean;
      readonly toggle: boolean;
      readonly moving: readonly FigureGeom[];
      readonly items: readonly string[];
      readonly copies: ReadonlyMap<string, string>;
    } & Pressed)
  | ({
      readonly kind: "resize";
      readonly handle: ResizeHandle;
      readonly figures: readonly FigureGeom[];
      readonly from: Rect;
      readonly dragging: boolean;
    } & Pressed)
  | ({
      readonly kind: "end";
      readonly geom: ConnectorGeom;
      readonly which: ConnectorEnd;
      readonly aim: AimState;
      readonly dragging: boolean;
    } & Pressed)
  | ({
      readonly kind: "bend";
      readonly geom: ConnectorGeom;
      readonly handle: Point;
      readonly dragging: boolean;
    } & Pressed)
  | ({ readonly kind: "swallow" } & Pressed);

/** Selected notes, references and loose cuts that follow a move; Alt copies them instead. */
export interface ItemChange {
  readonly ids: readonly string[];
  readonly dx: number;
  readonly dy: number;
  /** Original id → copy id when the items are copied rather than moved. */
  readonly copies: ReadonlyMap<string, string> | undefined;
}

type MoveSession = Extract<Session, { kind: "press" | "move" }>;

export interface Step {
  readonly session: Session;
  readonly overlay: Overlay | undefined;
  readonly drag:
    | { readonly ids: readonly string[]; readonly dx: number; readonly dy: number }
    | undefined;
}

export type Outcome =
  | { readonly kind: "none" }
  | { readonly kind: "create"; readonly geom: FigureGeom }
  | { readonly kind: "text"; readonly at: Point }
  | { readonly kind: "select"; readonly ids: readonly string[]; readonly mode: SelectMode }
  | {
      readonly kind: "change";
      readonly figures: readonly FigureGeom[];
      readonly items: ItemChange | undefined;
      readonly select: readonly string[] | undefined;
    };

export function spaceLookup(space: GestureSpace, measure: Measure | undefined): BindLookup {
  return lookupOf([...space.targets, ...figureBoxes(space.figures, measure)]);
}

function drawSpace(space: GestureSpace, env: GestureEnv, exclude: ReadonlySet<string>) {
  return {
    scale: space.scale,
    frame: space.frame,
    boxes: bindableBoxes(space.figures, space.targets, exclude, env.measure),
  };
}

export function beginDrawing(
  space: GestureSpace,
  tool: DrawTool,
  sample: Sample,
  env: GestureEnv,
  style: FigureGeom["style"],
): Session {
  const start = space.toSpace(sample.client);
  const pressed = { origin: sample.client, start };

  if (tool === "text") return { kind: "text", ...pressed };
  const press = { point: start, screen: sample.client, mods: sample.mods, time: sample.time };

  return {
    kind: "draw",
    draw: beginDraw(tool, env.newId(), style, press, drawSpace(space, env, new Set())),
    ...pressed,
  };
}

export const beginEnd = (geom: ConnectorGeom, which: ConnectorEnd, pressed: Pressed): Session => ({
  kind: "end",
  geom,
  which,
  aim: IDLE_AIM,
  dragging: false,
  ...pressed,
});

function delta(session: Pressed, point: Point): Point {
  return { x: point.x - session.start.x, y: point.y - session.start.y };
}

function snapCandidates(
  session: MoveSession,
  space: GestureSpace,
  lookup: BindLookup,
  env: GestureEnv,
): Rect[] {
  const ids = new Set(session.moving.map((geom) => geom.id));
  const itemKeys = new Set(session.items.map((id) => targetKey({ item: id })));

  return [
    ...space.figures
      .filter((geom) => !ids.has(geom.id))
      .map((geom) => figureBounds(geom, lookup, env.measure)),
    ...space.targets.filter((box) => !itemKeys.has(targetKey(box.target))),
    ...(space.frame === undefined
      ? []
      : [{ x: 0, y: 0, w: space.frame.width, h: space.frame.height }]),
  ];
}

function movement(session: MoveSession, sample: Sample, space: GestureSpace, env: GestureEnv) {
  const copies =
    session.copies.size > 0
      ? session.copies
      : new Map(
          [...session.moving.map((geom) => geom.id), ...session.items].map((id) => [
            id,
            env.newId(),
          ]),
        );

  const lookup = spaceLookup(space, env.measure);

  const result = moveFigures({
    figures: session.moving,
    delta: delta(session, space.toSpace(sample.client)),
    mods: sample.mods,
    snapping: env.snapping,
    scale: space.scale,
    others: env.snapping === sample.mods.mod ? [] : snapCandidates(session, space, lookup, env),
    frame: space.frame,
    lookup,
    items: new Set(session.items.map((id) => targetKey({ item: id }))),
    copies,
    ...(env.measure !== undefined && { measure: env.measure }),
  });

  const { delta: moved, duplicated } = result;

  const items: ItemChange | undefined =
    session.items.length === 0
      ? undefined
      : { ids: session.items, dx: moved.x, dy: moved.y, copies: duplicated ? copies : undefined };

  return { session: { ...session, kind: "move" as const, copies }, result, items };
}

function moveStep(
  session: MoveSession,
  sample: Sample,
  space: GestureSpace,
  env: GestureEnv,
): Step {
  const { result, items, ...next } = movement(session, sample, space, env);

  return {
    session: next.session,
    overlay: overlay(space.key, {
      figures: result.figures,
      guides: result.guides,
      selection: result.duplicated ? result.figures.map((geom) => geom.id) : undefined,
      moving: true,
    }),
    drag:
      items === undefined || items.copies !== undefined
        ? undefined
        : { ids: items.ids, dx: items.dx, dy: items.dy },
  };
}

export function stepSession(
  session: Session,
  sample: Sample,
  space: GestureSpace,
  env: GestureEnv,
): Step {
  const point = space.toSpace(sample.client);
  const dragging = pastThreshold(session.origin, sample.client);
  const idle = { session, overlay: undefined, drag: undefined };

  switch (session.kind) {
    case "swallow":
    case "text":
      return idle;
    case "draw": {
      const step = stepDraw(
        session.draw,
        { point, screen: sample.client, mods: sample.mods, time: sample.time },
        drawSpace(space, env, new Set()),
      );

      return {
        session: { ...session, draw: step.state },
        overlay:
          step.geom === undefined
            ? undefined
            : overlay(space.key, {
                figures: [step.geom],
                highlight: step.highlight,
                selection: [],
              }),
        drag: undefined,
      };
    }

    case "press":
    case "move": {
      if (session.kind === "press" && !dragging) return idle;

      return moveStep(session, sample, space, env);
    }

    case "resize": {
      if (!session.dragging && !dragging) return idle;
      const [first] = session.figures;

      const figures = resizeFigures({
        figures: session.figures,
        handle: session.handle,
        from: session.from,
        delta: delta(session, point),
        mods: sample.mods,
        minText: first?.kind === "text" ? minTextWidth(first.style.size, first.text) : 1,
      });

      return {
        session: { ...session, dragging: true },
        overlay: overlay(space.key, { figures }),
        drag: undefined,
      };
    }

    case "end": {
      if (!session.dragging && !dragging) return idle;
      const lookup = spaceLookup(space, env.measure);
      const exclude = new Set([targetKey({ item: session.geom.id })]);

      const step = dragConnectorEnd({
        geom: session.geom,
        which: session.which,
        point,
        screen: sample.client,
        time: sample.time,
        mods: sample.mods,
        scale: space.scale,
        boxes: drawSpace(space, env, exclude).boxes,
        lookup,
        aim: session.aim,
      });

      return {
        session: { ...session, aim: step.aim, dragging: true },
        overlay: overlay(space.key, { figures: [step.geom], highlight: step.highlight }),
        drag: undefined,
      };
    }

    case "bend": {
      if (!session.dragging && !dragging) return idle;
      const moved = delta(session, point);
      const handle = { x: session.handle.x + moved.x, y: session.handle.y + moved.y };

      const geom = bendConnector(
        session.geom,
        handle,
        space.scale,
        spaceLookup(space, env.measure),
      );

      return {
        session: { ...session, dragging: true },
        overlay: overlay(space.key, { figures: [geom] }),
        drag: undefined,
      };
    }
  }
}

export function finishSession(
  session: Session,
  sample: Sample,
  space: GestureSpace,
  env: GestureEnv,
): Outcome {
  const none = { kind: "none" } as const;

  if (session.kind === "text") return { kind: "text", at: session.start };

  if (session.kind === "draw") {
    const point = space.toSpace(sample.client);

    const geom = finishDraw(
      session.draw,
      { point, screen: sample.client, mods: sample.mods, time: sample.time },
      drawSpace(space, env, new Set()),
    );

    return geom === undefined ? none : { kind: "create", geom };
  }

  if (session.kind === "press" && !pastThreshold(session.origin, sample.client)) {
    if (!session.wasSelected) return none;

    return { kind: "select", ids: [session.id], mode: session.toggle ? "toggle" : "replace" };
  }

  if (session.kind === "swallow") return none;

  if (session.kind === "press" || session.kind === "move") {
    const { result, items } = movement(session, sample, space, env);
    const copied = (items?.ids ?? []).flatMap((id) => items?.copies?.get(id) ?? []);
    const figures = result.figures.map((geom) => geom.id);
    const select = result.duplicated ? [...figures, ...copied] : undefined;

    return { kind: "change", figures: result.figures, items, select };
  }

  const step = stepSession(session, sample, space, env);

  if (step.overlay === undefined) return none;

  return {
    kind: "change",
    figures: step.overlay.figures,
    items: undefined,
    select: step.overlay.selection,
  };
}

export function resizeSession(
  handle: ResizeHandle,
  figures: readonly FigureGeom[],
  space: GestureSpace,
  env: GestureEnv,
  pressed: Pressed,
): Session | undefined {
  const from = selectionBounds(figures, spaceLookup(space, env.measure), env.measure);

  if (from === undefined) return undefined;

  return { kind: "resize", handle, figures, from, dragging: false, ...pressed };
}
