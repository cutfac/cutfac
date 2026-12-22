import type { FigureGeom, Point } from "../../../../../src/core/figureModel.ts";
import type { CutSpaceRef, FigureGestureContext, FigureSpaceKey } from "./figure-contract.ts";
import { BOX_HANDLES } from "./figure-resize.ts";
import { canvasGeom, cutGeom } from "./figure-resolve.ts";
import {
  beginEnd,
  resizeSession,
  type GestureEnv,
  type GestureSpace,
  type Session,
} from "./figure-session.ts";

export const CANVAS_SPACE: FigureSpaceKey = { kind: "canvas" };

/** Only real controls keep a draw-tool press; card text and row headers are drawn over. */
const CONTROLS = [
  "input",
  "textarea",
  "select",
  "button",
  "a[href]",
  "[contenteditable]:not([contenteditable='false'])",
  "[role=textbox]",
  "[data-canvas-grip]",
  "[data-figure-pin-ui]",
].join(", ");

/** Presses on the editor or a pin's popup belong to that UI, never to a figure gesture. */
export function gestureBlocked(target: { closest(selector: string): object | null }): boolean {
  return target.closest("[data-figure-editor], [data-figure-pin-ui]") !== null;
}

/** The event's element, checked against the window it came from, which may be a detached one. */
export function elementOf(
  target: EventTarget | null,
  view: (Window & typeof globalThis) | null,
): Element | undefined {
  return view !== null && target instanceof view.Element ? target : undefined;
}

/** A control the press belongs to; a cut's picture frame and a row title are drawn over. */
export function directControl(target: Element): boolean {
  const control = target.closest(CONTROLS);

  return control !== null && !control.matches("[data-story-frame], [data-figure-drawable]");
}

export interface CanvasFlowLike {
  readonly getZoom: () => number;
  readonly screenToFlowPosition: (client: Point) => Point;
}

export function canvasSpace(
  ctx: Pick<FigureGestureContext, "canvasFigures" | "canvasItems" | "targets">,
  flow: CanvasFlowLike,
): GestureSpace {
  return {
    key: CANVAS_SPACE,
    scale: flow.getZoom(),
    frame: undefined,
    figures: ctx.canvasFigures.map(canvasGeom),
    targets: ctx.targets,
    stored: new Map(ctx.canvasFigures.map((item) => [item.id, item])),
    items: new Map(ctx.canvasItems.map((item) => [item.id, item])),
    toSpace: (client) => flow.screenToFlowPosition(client),
  };
}

export function cutSpace(ref: CutSpaceRef): GestureSpace {
  const rect = ref.element.getBoundingClientRect();
  const { frame } = ref;

  return {
    key: { kind: "cut", shotId: ref.shotId },
    scale: rect.width / frame.width,
    frame,
    figures: ref.figures.map((figure) => cutGeom(figure, frame)),
    targets: [],
    stored: new Map(),
    items: new Map(),
    toSpace: (client) => ({
      x: ((client.x - rect.left) / rect.width) * frame.width,
      y: ((client.y - rect.top) / rect.height) * frame.height,
    }),
  };
}

export function selectedIn(space: GestureSpace, ctx: FigureGestureContext): readonly string[] {
  if (space.key.kind === "canvas") return ctx.selected;
  const { shotId } = space.key;

  return ctx.cutSelected?.shotId === shotId ? ctx.cutSelected.ids : [];
}

/**
 * The space a figure element belongs to, or undefined when its cut can't be edited now. Handles
 * may stick out of the picture, so the cut is looked up at the nearest point inside it.
 */
export function figureSpace(
  element: Element,
  client: Point,
  ctx: FigureGestureContext,
  canvas: () => GestureSpace,
): GestureSpace | undefined {
  const cut = element.closest<HTMLElement>("[data-cut-figures]");

  if (cut === null) return ctx.layoutLocked ? undefined : canvas();
  const rect = cut.getBoundingClientRect();

  const probe = {
    x: Math.min(rect.right - 1, Math.max(rect.left + 1, client.x)),
    y: Math.min(rect.bottom - 1, Math.max(rect.top + 1, client.y)),
  };

  const hit = ctx.cutAt(probe);

  if (hit.kind !== "editable" || hit.ref.shotId !== cut.dataset.cutFigures) return undefined;

  return cutSpace(hit.ref);
}

export interface Press {
  readonly session: Session;
  readonly space: GestureSpace;
  /** Selection to apply right away so the drag moves what was pressed. */
  readonly select:
    | { readonly ids: readonly string[]; readonly mode: "replace" | "toggle" }
    | undefined;
}

const isConnector = (geom: FigureGeom | undefined) =>
  geom !== undefined && (geom.kind === "arrow" || geom.kind === "line") ? geom : undefined;

/** A Select-tool press on a figure, its label, a handle or a selected figure's inside. */
export function pressFigure(
  target: Element,
  client: Point,
  shift: boolean,
  ctx: FigureGestureContext,
  canvas: () => GestureSpace,
  env: GestureEnv,
): Press | undefined {
  const element = target.closest<HTMLElement | SVGElement>("[data-figure-id]");
  const id = element?.dataset.figureId;

  if (element === null || id === undefined) return undefined;
  const space = figureSpace(element, client, ctx, canvas);

  if (space === undefined) return undefined;
  const pressed = { origin: client, start: space.toSpace(client) };
  const selected = selectedIn(space, ctx);
  const handle = element.dataset.figureHandle;

  if (handle !== undefined) {
    const connector = isConnector(space.figures.find((geom) => geom.id === id));

    if (handle === "start" || handle === "end")
      return connector === undefined
        ? undefined
        : { session: beginEnd(connector, handle, pressed), space, select: undefined };

    if (handle === "bend")
      return connector === undefined
        ? undefined
        : { session: bendSession(connector, pressed), space, select: undefined };

    const name = BOX_HANDLES.find((entry) => entry === handle);
    const figures = space.figures.filter((geom) => selected.includes(geom.id));

    const session =
      name === undefined ? undefined : resizeSession(name, figures, space, env, pressed);

    return session === undefined ? undefined : { session, space, select: undefined };
  }

  const geom = space.figures.find((entry) => entry.id === id);

  if (geom === undefined) return undefined;
  const wasSelected = selected.includes(id);
  const keep = wasSelected || shift;

  const moving = space.figures.filter(
    (entry) => entry.id === id || (keep && selected.includes(entry.id)),
  );

  const figureIds = new Set(space.figures.map((entry) => entry.id));

  const items =
    space.key.kind === "canvas" && keep
      ? ctx.selected.filter(
          (item) =>
            !figureIds.has(item) &&
            ctx.targets.some((box) => "item" in box.target && box.target.item === item),
        )
      : [];

  return {
    session: {
      kind: "press",
      id,
      wasSelected,
      toggle: shift,
      moving,
      items,
      copies: new Map(),
      ...pressed,
    },
    space,
    select: wasSelected ? undefined : { ids: [id], mode: shift ? "toggle" : "replace" },
  };
}

function bendSession(
  geom: Extract<FigureGeom, { kind: "arrow" | "line" }>,
  pressed: { readonly origin: Point; readonly start: Point },
): Session {
  return { kind: "bend", geom, handle: pressed.start, dragging: false, ...pressed };
}
