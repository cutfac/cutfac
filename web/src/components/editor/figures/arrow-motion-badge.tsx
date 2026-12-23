import { createContext, use } from "react";

import {
  CUT_FRAME_WIDTH,
  FIGURE_FONT,
  FIGURE_STROKE,
  type ArrowMotion,
  type FigureGeom,
  type FrameSpace,
  type Point,
  type Rect,
  type ResolvedConnector,
} from "../../../../../src/core/figureModel.ts";
import { shaft } from "../../../../../src/core/figureShaft.ts";
import { canvasFiguresEn } from "../../../i18n/canvas-figures-en.ts";
import { labelLayout } from "./figure-label.ts";
import { figureHalo, figureStroke, type InkSpace } from "./figure-palette.ts";
import { layoutText } from "./figure-text.ts";

export const FigureMotionLabels = createContext<Readonly<Record<ArrowMotion, string>>>(
  canvasFiguresEn.motions,
);

const BADGE_HEIGHT = 22;

const BADGE_PAD_X = 8;

const BADGE_GAP = 4;

/** Clearance around the bend handle and shaft at the midpoint of an unlabeled arrow. */
const BEND_CLEARANCE = 12;

/** Smallest zoom the screen-sized bend handle clearance scales against. */
const MIN_HANDLE_SCALE = 0.15;

/** Space kept between a badge and the edge of its cut frame. */
const FRAME_MARGIN = 2;

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max));

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
}

function segmentHitsRect(a: Point, b: Point, rect: Rect): boolean {
  let enter = 0;
  let leave = 1;

  const edges: readonly (readonly [number, number])[] = [
    [a.x - b.x, a.x - rect.x],
    [b.x - a.x, rect.x + rect.w - a.x],
    [a.y - b.y, a.y - rect.y],
    [b.y - a.y, rect.y + rect.h - a.y],
  ];

  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }

    const t = q / p;

    if (p < 0) {
      if (t > leave) return false;

      if (t > enter) enter = t;
    } else {
      if (t < enter) return false;

      if (t < leave) leave = t;
    }
  }

  return enter <= leave;
}

function project(points: readonly Point[], axis: Point) {
  let min = Infinity;
  let max = -Infinity;

  for (const point of points) {
    const value = point.x * axis.x + point.y * axis.y;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }

  return { min, max };
}

function triangleHitsRect(a: Point, b: Point, c: Point, rect: Rect): boolean {
  const corners: readonly Point[] = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.w, y: rect.y },
    { x: rect.x + rect.w, y: rect.y + rect.h },
    { x: rect.x, y: rect.y + rect.h },
  ];

  const triangle = [a, b, c] as const;

  const sides = [
    [a, b],
    [b, c],
    [c, a],
  ] as const;

  const axes: readonly Point[] = [
    { x: 1, y: 0 },
    { x: 0, y: 1 },
  ];

  const allAxes = [
    ...axes,
    ...sides.map(([start, end]) => ({ x: start.y - end.y, y: end.x - start.x })),
  ];

  for (const axis of allAxes) {
    const left = project(triangle, axis);
    const right = project(corners, axis);

    if (left.max < right.min || right.max < left.min) return false;
  }

  return true;
}

function shaftHitsRect(curve: ReturnType<typeof shaft>, rect: Rect): boolean {
  if (curve.arc === undefined) return segmentHitsRect(curve.at(0), curve.at(1), rect);

  const steps = Math.min(512, Math.max(24, Math.ceil(curve.length / 2)));
  let previous = curve.at(0);

  for (let step = 1; step <= steps; step++) {
    const next = curve.at(step / steps);

    if (segmentHitsRect(previous, next, rect)) return true;
    previous = next;
  }

  return false;
}

function clearOfArrow(
  resolved: ResolvedConnector,
  curve: ReturnType<typeof shaft>,
  box: Rect,
  margin: number,
  label: Rect | undefined,
): boolean {
  const clearance: Rect = {
    x: box.x - margin,
    y: box.y - margin,
    w: box.w + margin * 2,
    h: box.h + margin * 2,
  };

  if (label !== undefined && rectsOverlap(clearance, label)) return false;

  if (!rectsOverlap(clearance, resolved.bounds)) return true;

  const { head } = resolved;

  if (head !== undefined && triangleHitsRect(head.left, head.tip, head.right, clearance))
    return false;

  return !shaftHitsRect(curve, clearance);
}

export interface ArrowMotionBadgeProps {
  readonly geom: FigureGeom;
  readonly resolved: ResolvedConnector;
  readonly hideText: boolean;
  /** Painted behind canvas ink, such as the figure layer's stage color. */
  readonly backing: string;
  readonly space: InkSpace;
  /** Cut frame the badge must stay inside; undefined on the open canvas. */
  readonly frame: FrameSpace | undefined;
  /** Screen pixels per space unit, so low zoom keeps the badge clear of the bend handle. */
  readonly scale?: number;
}

/** A compact, outlined tag for an arrow's movement intent. */
export function ArrowMotionBadge({
  geom,
  resolved,
  hideText,
  backing,
  space,
  frame,
  scale = 1,
}: ArrowMotionBadgeProps) {
  const labels = use(FigureMotionLabels);

  if (hideText || geom.kind !== "arrow" || geom.motion === undefined) return null;
  const text = labels[geom.motion];
  const { color } = geom.style;
  const ink = figureStroke(color, space);
  const halo = figureHalo(color, space);
  const width = Math.ceil(layoutText(text, "s").widest) + BADGE_PAD_X * 2;

  const labelled = geom.text !== undefined && geom.text.trim() !== "";
  const label = labelLayout(geom, resolved);

  // The bend handle is screen-sized, so its clearance grows as the space zooms out.
  const handleClearance = Math.max(
    BEND_CLEARANCE,
    Math.ceil(BEND_CLEARANCE / Math.max(MIN_HANDLE_SCALE, scale)),
  );

  const reserveHalf = labelled ? Math.max(label.h / 2, handleClearance) : handleClearance;

  const frameWidth = frame?.width ?? (space === "cut" ? CUT_FRAME_WIDTH : undefined);
  const frameHeight = frame?.height;

  const curve = shaft(resolved);
  const before = curve.at(0.49);
  const after = curve.at(0.51);
  const tangent = { x: after.x - before.x, y: after.y - before.y };
  const tangentLength = Math.hypot(tangent.x, tangent.y);

  const unit =
    tangentLength === 0
      ? { x: 1, y: 0 }
      : { x: tangent.x / tangentLength, y: tangent.y / tangentLength };

  const normal = { x: -unit.y, y: unit.x };

  const stamped = (x: number, y: number): Rect => ({
    x,
    y,
    w: width,
    h: BADGE_HEIGHT,
  });

  const centered = resolved.middle.x - width / 2;

  const above = stamped(centered, resolved.middle.y - reserveHalf - BADGE_GAP - BADGE_HEIGHT);

  const below = stamped(centered, resolved.middle.y + reserveHalf + BADGE_GAP);

  const side = (sign: 1 | -1): Rect => {
    const nx = normal.x * sign;
    const ny = normal.y * sign;

    const labelHalf = labelled ? (Math.abs(nx) * label.w) / 2 + (Math.abs(ny) * label.h) / 2 : 0;

    const clearance = Math.max(handleClearance, labelHalf) + BADGE_GAP;
    const support = (Math.abs(nx) * width) / 2 + (Math.abs(ny) * BADGE_HEIGHT) / 2;
    const distance = clearance + support;

    return stamped(
      resolved.middle.x + nx * distance - width / 2,
      resolved.middle.y + ny * distance - BADGE_HEIGHT / 2,
    );
  };

  const behindTail = (): Rect => {
    const support = (Math.abs(unit.x) * width) / 2 + (Math.abs(unit.y) * BADGE_HEIGHT) / 2;
    const distance = support + BADGE_GAP;

    return stamped(
      resolved.start.x - unit.x * distance - width / 2,
      resolved.start.y - unit.y * distance - BADGE_HEIGHT / 2,
    );
  };

  const fit = (box: Rect): Rect => ({
    ...box,
    x:
      frameWidth === undefined
        ? box.x
        : clamp(box.x, FRAME_MARGIN, frameWidth - width - FRAME_MARGIN),
    y:
      frameHeight === undefined
        ? box.y
        : clamp(box.y, FRAME_MARGIN, frameHeight - BADGE_HEIGHT - FRAME_MARGIN),
  });

  const margin = FIGURE_STROKE[geom.style.size] / 2 + 0.5;

  const candidates = [
    ...(frameHeight === undefined || above.y >= FRAME_MARGIN ? [above] : []),
    below,
    side(1),
    side(-1),
    behindTail(),
  ].map(fit);

  const labelBounds: Rect | undefined = labelled ? label : undefined;

  const chosen =
    candidates.find((box) => clearOfArrow(resolved, curve, box, margin, labelBounds)) ?? fit(below);

  const pill = {
    x: chosen.x,
    y: chosen.y,
    width: chosen.w,
    height: chosen.h,
    rx: chosen.h / 2,
  };

  const line = {
    x: chosen.x + width / 2,
    y: chosen.y + BADGE_HEIGHT / 2,
    fontSize: FIGURE_FONT.s,
    textAnchor: "middle" as const,
    dominantBaseline: "central" as const,
    className: "font-sans font-medium whitespace-pre",
  };

  return (
    <g data-arrow-motion={geom.motion}>
      {halo !== undefined && (
        <rect
          {...pill}
          fill="none"
          stroke={halo.color}
          strokeWidth={1 + halo.spread * 2}
          strokeLinejoin="round"
          opacity={halo.opacity}
        />
      )}
      <rect
        {...pill}
        fill={halo?.color ?? backing}
        {...(halo !== undefined && { opacity: halo.opacity })}
        stroke={ink}
        strokeOpacity={0.35}
        strokeWidth={1}
      />
      {halo !== undefined && (
        <text
          {...line}
          fill={halo.color}
          stroke={halo.color}
          strokeWidth={halo.spread * 2}
          strokeLinejoin="round"
          opacity={halo.opacity}
        >
          {text}
        </text>
      )}
      <text {...line} fill={ink}>
        {text}
      </text>
    </g>
  );
}
