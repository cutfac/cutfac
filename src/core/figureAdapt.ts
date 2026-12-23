import { Schema } from "effect";

import type { Binding, CanvasFigure, CanvasRect, CanvasText, Terminal } from "./canvasFigure.ts";
import type { CutFigure, CutRect, CutTerminal, CutText } from "./cutFigure.ts";
import { textBox } from "./figureGeometry.ts";
import {
  DEFAULT_FIGURE_STYLE,
  type ConnectorGeom,
  type FigureGeom,
  type FigureStyle,
  type FrameSpace,
  type GeomBinding,
  type GeomTerminal,
  type Point,
  type Rect,
} from "./figureModel.ts";

function styleOf({
  color = DEFAULT_FIGURE_STYLE.color,
  size = DEFAULT_FIGURE_STYLE.size,
  fill = DEFAULT_FIGURE_STYLE.fill,
}: Partial<FigureStyle>): FigureStyle {
  return { color, size, fill };
}

function storedFields({ id, kind, style: { color, size, fill } }: FigureGeom) {
  return {
    id,
    ...(color !== DEFAULT_FIGURE_STYLE.color && { color }),
    ...(size !== DEFAULT_FIGURE_STYLE.size && { size }),
    ...((kind === "rect" || kind === "ellipse") && fill !== DEFAULT_FIGURE_STYLE.fill && { fill }),
  };
}

const canvasUnits = { width: 1, height: 1 };

type BoxGeom = Exclude<FigureGeom, ConnectorGeom>;

function readBox(
  item: CanvasRect | CanvasText | CutRect | CutText,
  { width, height }: FrameSpace,
): BoxGeom {
  const base = { id: item.id, style: styleOf(item), x: item.x * width, y: item.y * height };

  if (item.kind === "text")
    return {
      ...base,
      kind: item.kind,
      text: item.text,
      ...(item.w !== undefined && { w: item.w * width }),
    };

  return {
    ...base,
    kind: item.kind,
    w: item.w * width,
    h: item.h * height,
    ...(item.text !== undefined && { text: item.text }),
  };
}

function writeBox(geom: BoxGeom, { width, height }: FrameSpace) {
  const base = { ...storedFields(geom), x: geom.x / width, y: geom.y / height };

  if (geom.kind === "text")
    return {
      ...base,
      kind: geom.kind,
      text: geom.text,
      ...(geom.w !== undefined && { w: geom.w / width }),
    } as const;

  return {
    ...base,
    kind: geom.kind,
    w: geom.w / width,
    h: geom.h / height,
    ...(geom.text !== undefined && { text: geom.text }),
  } as const;
}

const isItemId = Schema.is(Schema.String);

function binding({ to, at, exact }: Binding): GeomBinding {
  return {
    target: isItemId(to) ? { item: to } : to,
    ...(at !== undefined && { anchor: at }),
    ...(exact === true && { exact }),
  };
}

function aim({ anchor, exact }: GeomBinding) {
  return {
    ...(anchor !== undefined && { at: anchor }),
    ...(exact === true && { exact: true as const }),
  };
}

function absolute(origin: Point, { x, y, bind }: Terminal): GeomTerminal {
  return {
    point: { x: origin.x + x, y: origin.y + y },
    ...(bind !== undefined && { bind: binding(bind) }),
  };
}

export function canvasFigureToGeom(item: CanvasFigure): FigureGeom {
  if (item.kind !== "arrow" && item.kind !== "line") return readBox(item, canvasUnits);

  return {
    id: item.id,
    kind: item.kind,
    start: absolute(item, item.start),
    end: absolute(item, item.end),
    bend: item.bend ?? 0,
    style: styleOf(item),
    ...(item.kind === "arrow" && item.text !== undefined && { text: item.text }),
    ...(item.kind === "arrow" && item.motion !== undefined && { motion: item.motion }),
  };
}

function relative(origin: Point, { point, bind }: GeomTerminal, arrow: boolean): Terminal {
  const end = { x: point.x - origin.x, y: point.y - origin.y };

  if (!arrow || bind === undefined) return end;
  const to = "item" in bind.target ? bind.target.item : bind.target;

  return { ...end, bind: { to, ...aim(bind) } };
}

export function geomToCanvasFigure(geom: FigureGeom, rev?: number): CanvasFigure {
  const revision = rev === undefined ? {} : { rev };

  if (geom.kind !== "arrow" && geom.kind !== "line")
    return { ...writeBox(geom, canvasUnits), ...revision };

  const origin = {
    x: Math.min(geom.start.point.x, geom.end.point.x),
    y: Math.min(geom.start.point.y, geom.end.point.y),
  };

  const arrow = geom.kind === "arrow";

  return {
    ...storedFields(geom),
    ...revision,
    kind: geom.kind,
    ...origin,
    start: relative(origin, geom.start, arrow),
    end: relative(origin, geom.end, arrow),
    ...(geom.bend !== 0 && { bend: geom.bend }),
    ...(arrow && geom.text !== undefined && { text: geom.text }),
    ...(arrow && geom.motion !== undefined && { motion: geom.motion }),
  };
}

function inFrame({ x, y, to, ...anchor }: CutTerminal, frame: FrameSpace): GeomTerminal {
  return {
    point: { x: x * frame.width, y: y * frame.height },
    ...(to !== undefined && { bind: binding({ to, ...anchor }) }),
  };
}

export function cutFigureToGeom(item: CutFigure, frame: FrameSpace): FigureGeom {
  if (item.kind !== "arrow" && item.kind !== "line") return readBox(item, frame);

  return {
    id: item.id,
    kind: item.kind,
    start: inFrame(item.start, frame),
    end: inFrame(item.end, frame),
    bend: (item.bend ?? 0) * frame.width,
    style: styleOf(item),
    ...(item.kind === "arrow" && item.text !== undefined && { text: item.text }),
    ...(item.kind === "arrow" && item.motion !== undefined && { motion: item.motion }),
  };
}

function fractions({ point, bind }: GeomTerminal, frame: FrameSpace, arrow: boolean): CutTerminal {
  return {
    x: point.x / frame.width,
    y: point.y / frame.height,
    ...(arrow &&
      bind !== undefined &&
      "item" in bind.target && { to: bind.target.item, ...aim(bind) }),
  };
}

export function geomToCutFigure(geom: FigureGeom, frame: FrameSpace): CutFigure {
  if (geom.kind !== "arrow" && geom.kind !== "line") return writeBox(geom, frame);
  const arrow = geom.kind === "arrow";

  return {
    ...storedFields(geom),
    kind: geom.kind,
    start: fractions(geom.start, frame, arrow),
    end: fractions(geom.end, frame, arrow),
    ...(geom.bend !== 0 && { bend: geom.bend / frame.width }),
    ...(arrow && geom.text !== undefined && { text: geom.text }),
    ...(arrow && geom.motion !== undefined && { motion: geom.motion }),
  };
}

export function storedFigureBounds(item: CanvasFigure): Rect {
  const { x, y } = item;

  switch (item.kind) {
    case "rect":
    case "ellipse":
      return { x, y, w: item.w, h: item.h };
    case "text":
      return textBox({ ...item, style: styleOf(item) });
    case "arrow":
    case "line":
      return {
        x: x + Math.min(item.start.x, item.end.x),
        y: y + Math.min(item.start.y, item.end.y),
        w: Math.max(1, Math.abs(item.end.x - item.start.x)),
        h: Math.max(1, Math.abs(item.end.y - item.start.y)),
      };
  }
}
