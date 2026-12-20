import { expect, test } from "bun:test";

import {
  anchorFor,
  angleSnap,
  bindPoint,
  boxBindBox,
  connectorBend,
  figureBounds,
  figureIntersectsRect,
  freezeBindings,
  hitFigure,
  pickBindTarget,
  resizeBox,
  resolveConnector,
  scaleFigures,
  snapPoint,
  snapRect,
  textBox,
} from "../src/core/figureGeometry.ts";
import {
  DEFAULT_FIGURE_STYLE as style,
  targetKey,
  type BindBox,
  type BindLookup,
  type FigureGeom,
  type GeomTerminal,
  type Point,
} from "../src/core/figureModel.ts";

const none = () => undefined;

const measure = () => ({ w: 105, h: 25 });

const point = (x: number, y: number) => ({ x, y });

const free = (x: number, y: number): GeomTerminal => ({ point: point(x, y) });

const bound = (box: BindBox): GeomTerminal => ({
  point: point(-999, -999),
  bind: { target: box.target },
});

const targets =
  (...boxes: BindBox[]): BindLookup =>
  (target) =>
    boxes.find((box) => targetKey(box.target) === targetKey(target));

const arrow = {
  kind: "arrow",
  id: "a",
  start: free(0, 0),
  end: free(100, 0),
  bend: 0,
  style,
} as const;

const line = { ...arrow, kind: "line", style: { ...style, size: "s" } } as const;

const rect = { kind: "rect", id: "r", x: 0, y: 0, w: 80, h: 80, style } as const;

const left: BindBox = { ...boxBindBox(rect), stroke: 2 };

const right: BindBox = { ...left, target: { row: "row", cut: "cut" }, x: 200 };

function near(actual: Point, x: number, y: number) {
  expect(actual.x).toBeCloseTo(x, 5);
  expect(actual.y).toBeCloseTo(y, 5);
}

test("positive bend goes up for a rightward chord; lateral handle drift does not move the midpoint", () => {
  const bend = connectorBend(point(0, 0), point(100, 0), point(78, -40));

  expect(bend).toBe(40);
  near(resolveConnector({ ...line, bend }, none).middle, 50, -40);
  near(resolveConnector({ ...line, bend: -4 }, none).middle, 50, 4);
  expect(resolveConnector({ ...line, bend: -3.99 }, none).arc).toBeUndefined();
});

test("a major arc includes both horizontal extrema; only an arrow has a tangent head", () => {
  const major = resolveConnector({ ...line, bend: 100 }, none);

  expect(major.arc?.large).toBe(1);
  expect(major.bounds.x).toBeCloseTo(-13.25);
  expect(major.bounds.w).toBeCloseTo(126.5);
  expect(major.head).toBeUndefined();

  const { head, bounds } = resolveConnector({ ...arrow, bend: 50 }, none);

  // The semicircle ends pointing straight down, with wings to either side of the endpoint.
  near(head!.left, 105.868395, -11.036845);
  near(head!.right, 94.131605, -11.036845);
  expect(bounds.x + bounds.w).toBeCloseTo(107.118395);
});

test("diagonal bindings clip each end at its own near corner, including the stroke gap", () => {
  for (const [outline, inset] of [
    ["rect", -6],
    ["roundrect", 20 - 26 / Math.SQRT2],
    ["ellipse", 40 - 46 / Math.SQRT2],
  ] as const) {
    const a = { ...left, outline, radius: 20 };
    const b = { ...right, outline, radius: 20, y: 200 };
    const result = resolveConnector({ ...arrow, start: bound(a), end: bound(b) }, targets(a, b));

    near(result.start, 80 - inset, 80 - inset);
    near(result.end, 200 + inset, 200 + inset);
  }
});

test("bending keeps both tips on the grown outlines and the handle halfway along the visible arc", () => {
  const a = { ...left, x: -24, y: -24, w: 48, h: 48 };
  const b = { ...right, x: 76, y: -24, w: 48, h: 48 };
  const geom = { ...arrow, bend: 50, start: bound(a), end: bound(b) };
  const clipped = resolveConnector(geom, targets(a, b));

  near(clipped.start, 10, -30);
  near(clipped.end, 90, -30);
  near(clipped.middle, 50, -50);

  const ellipse: BindBox = { ...b, outline: "ellipse", x: 60, w: 80 };
  const { end } = resolveConnector(geom, targets(a, ellipse), { gap: 0 });

  expect(end.y).toBeLessThan(0);
  expect(Math.hypot((end.x - 100) / 40, end.y / 24)).toBeCloseTo(1, 6);
  expect(Math.hypot(end.x - 50, end.y)).toBeCloseTo(50, 6);
});

test("a loop that enters the target twice stops at the first crossing, shortening the SVG arc", () => {
  const tall = { ...right, x: 90, y: -100, w: 20, h: 200 };
  const geom = { ...arrow, end: bound(tall), bend: 100 };
  const visible = resolveConnector(geom, targets(tall), { gap: 0 });

  expect(visible.end.x).toBeCloseTo(90);
  expect(visible.end.y).toBeLessThan(-80);
  expect(visible.arc?.large).toBe(0);
});

test("exact binding uses the fraction on the live box, not the fallback or a clipped point", () => {
  expect(anchorFor(right, point(190, 60))).toEqual(point(0, 0.75));
  expect(bindPoint(right, undefined)).toEqual(point(240, 40));

  const bind = { target: right.target, anchor: point(0.25, 0.75), exact: true };
  const geom = { ...arrow, end: { ...free(-20, -40), bind }, bend: 35 };

  expect(resolveConnector(geom, targets(right)).end).toEqual(point(220, 60));
  expect(resolveConnector(geom, none).end).toEqual(point(-20, -40));
});

test("same target, overlapping targets and coincident points give a finite horizontal 10-unit stub from the start", () => {
  const overlap = { ...right, x: 65 };

  for (const end of [bound(left), bound(overlap), free(40, 40)]) {
    const start = end.bind === undefined ? free(40, 40) : bound(left);
    const visible = resolveConnector({ ...arrow, start, end, bend: 80 }, targets(left, overlap));

    near(visible.start, 40, 40);
    near(visible.end, 50, 40);
    expect(visible.arc).toBeUndefined();
  }
});

test("contained or too-close free endpoints stay fixed while a 10-unit stub follows the chord", () => {
  const inside = resolveConnector(
    { ...arrow, start: bound(left), end: free(40, 60) },
    targets(left),
  );

  near(inside.start, 40, 50);
  near(inside.end, 40, 60);

  const short = resolveConnector(
    { ...arrow, start: free(90, 40), end: bound(left) },
    targets(left),
  );

  near(short.start, 90, 40);
  near(short.end, 80, 40);
});

test("an aim at an ellipse box corner that misses the outline leaves a visible stub", () => {
  const ellipse: BindBox = { ...right, outline: "ellipse" };
  const bind = { target: ellipse.target, anchor: point(0, 0) };
  const geom = { ...arrow, end: { ...free(-1, 0), bind } };
  const result = resolveConnector(geom, targets(ellipse), { gap: 0 });

  near(result.start, 0, 0);
  near(result.end, 10, 0);
});

test("removal freezes only the deleted cut's terminal at the last visible tip, not the cached coordinates", () => {
  const start = bound(left);
  const linked = { ...arrow, start, end: bound(right) };

  const changed = freezeBindings(
    [rect, linked, { ...arrow, id: "unrelated", start }],
    new Set([targetKey(right.target)]),
    targets(left, right),
  );

  expect(changed).toHaveLength(1);
  expect(changed[0]).toMatchObject({
    id: "a",
    start,
    end: { point: { x: expect.closeTo(194), y: 40 } },
  });
  expect(changed[0]).not.toHaveProperty("end.bind");
});

test("hit tolerance extends past thin strokes, not the entire line or arc bounding box", () => {
  expect(hitFigure(line, point(50, 6.7), 6, none)).toBe("stroke");
  expect(hitFigure(line, point(50, 6.8), 6, none)).toBeUndefined();
  expect(hitFigure(line, point(-5, 5), 6, none)).toBeUndefined();

  const curve = { ...line, bend: -50 };

  expect(hitFigure(curve, point(50, 45), 6, none)).toBe("stroke");
  expect(hitFigure(curve, point(50, 0), 6, none)).toBeUndefined();
});

test("an elongated ellipse stays equally easy to grab along its narrow sides and tips", () => {
  const flat = { ...rect, kind: "ellipse", w: 2000, h: 40 } as const;

  expect(hitFigure(flat, point(1800, 39), 6, none)).toBe("stroke");
  expect(hitFigure(flat, point(1800, 40), 6, none)).toBeUndefined();
  expect(hitFigure(flat, point(2007, 20), 6, none)).toBe("stroke");
  expect(hitFigure(flat, point(1900, 20), 6, none)).toBeUndefined();
});

test("hollow interiors pass through unless selected, and labels take priority over stroke or fill", () => {
  const p = point(40, 40);

  for (const kind of ["rect", "ellipse"] as const) {
    const box = { ...rect, kind };

    expect(hitFigure(box, p, 6, none)).toBeUndefined();
    expect(hitFigure(box, p, 6, none, { selected: true })).toBe("fill");
    expect(hitFigure({ ...box, style: { ...style, fill: "semi" } }, p, 6, none)).toBe("fill");
    expect(hitFigure({ ...box, text: "A" }, p, 6, none)).toBe("label");
  }

  expect(hitFigure({ ...arrow, bend: 30, text: "A" }, point(50, -30), 6, none)).toBe("label");
});

test("estimated text preserves empty lines and wraps; real measurements govern hit and binding bounds", () => {
  const text = { id: "t", kind: "text", style, text: "abcd\n\nz", x: 8, y: 9 } as const;

  expect(textBox(text).w).toBeCloseTo(43.2);
  expect(textBox({ ...text, w: 22 }).h).toBeCloseTo(93.6);
  expect(figureBounds(text, none, measure)).toEqual({ x: 8, y: 9, w: 105, h: 25 });
  expect(boxBindBox(text, measure)).toMatchObject({ w: 105, h: 25, outline: "rect" });
  expect(hitFigure(text, point(100, 20), 0, none, { measure })).toBe("label");
});

test("Korean text bounds and wrapping count wide glyphs at a full em and spaces at 0.6", () => {
  const text = {
    id: "t",
    kind: "text",
    style,
    text: "주인공이 걸어 들어온다",
    x: 8,
    y: 9,
  } as const;

  expect(textBox(text).w).toBeCloseTo(201.6);
  expect(textBox({ ...text, w: 72 }).h).toBeCloseTo(70.2);
});

test("marquee must touch or enclose the outline; an empty interior or ellipse corner does not select", () => {
  const ellipse = { ...rect, kind: "ellipse" } as const;

  for (const box of [rect, ellipse]) {
    expect(figureIntersectsRect(box, { x: 39, y: -5, w: 2, h: 10 }, none)).toBe(true);
    expect(figureIntersectsRect(box, { x: -10, y: -10, w: 100, h: 100 }, none)).toBe(true);
    expect(figureIntersectsRect(box, { x: 20, y: 20, w: 20, h: 20 }, none)).toBe(false);
  }

  expect(figureIntersectsRect(ellipse, { x: 0, y: 0, w: 5, h: 5 }, none)).toBe(false);

  const arc = { ...line, bend: 50 };

  expect(figureIntersectsRect(arc, { x: 19, y: -42, w: 2, h: 4 }, none)).toBe(true);
  expect(figureIntersectsRect(arc, { x: 19, y: -25, w: 2, h: 4 }, none)).toBe(false);
});

test("binding favors the smallest containing box, with later boxes winning ties and excluded keys skipped", () => {
  const small = { ...left, w: 40, h: 40, target: { item: "small" } };
  const top = { ...small, target: { item: "top" } };
  const boxes = [small, left, top];
  const p = point(35, 35);

  expect(pickBindTarget(p, boxes, { margin: 5 })).toBe(top);
  expect(pickBindTarget(p, boxes, { margin: 5, exclude: new Set(["item:top"]) })).toBe(small);
  expect(pickBindTarget(point(42, 42), boxes, { margin: 5 })).toBe(left);

  const curved: BindBox = { ...small, outline: "ellipse" };

  expect(pickBindTarget(point(-2, 2), [curved], { margin: 5 })).toBeUndefined();
  expect(pickBindTarget(point(-2, 2), [left, curved], { margin: 10 })).toBe(left);
});

test("snap each axis independently and span the guides across both final rectangles", () => {
  const others = [
    { x: 30, y: 100, w: 20, h: 10 },
    { x: 150, y: 4, w: 15, h: 20 },
  ];

  expect(snapRect({ x: 19, y: 10, w: 10, h: 10 }, others, 3)).toEqual({
    dx: 1,
    dy: -1,
    guides: [
      { axis: "x", at: 30, from: 9, to: 110 },
      { axis: "y", at: 14, from: 20, to: 165 },
    ],
  });
  expect(snapPoint(point(42, 31), others, 2)).toEqual({
    point: point(40, 31),
    guides: [{ axis: "x", at: 40, from: 31, to: 110 }],
  });
});

test("angle snap rounds to the nearest 15 degrees around the press point without shortening the line", () => {
  near(angleSnap(point(4, 10), point(8, 7), 15), 8.330127, 7.5);
});

test("resize flips through the stationary corner, or mirrors around center with aspect locked", () => {
  const start = { x: 10, y: 20, w: 80, h: 40 };
  const options = { keepAspect: false, fromCenter: false };

  expect(resizeBox(start, "nw", point(100, 55), options)).toEqual({ x: 90, y: 60, w: 20, h: 15 });
  expect(resizeBox(start, "se", point(40, 5), { ...options, keepAspect: true })).toEqual({
    x: 10,
    y: 20,
    w: 120,
    h: 60,
  });
  expect(resizeBox(start, "e", point(-20, 50), { keepAspect: true, fromCenter: true })).toEqual({
    x: 30,
    y: 30,
    w: 40,
    h: 20,
  });
  expect(resizeBox(start, "w", point(80, 0), { ...options, min: 12 }).x).toBe(78);
});

test("group scaling moves free terminals but leaves bindings and automatic text widths intact", () => {
  const text = { id: "t", kind: "text", style, text: "A", x: 20, y: 40 } as const;

  const items: FigureGeom[] = [
    rect,
    text,
    { ...text, id: "wrap", w: 20 },
    { ...arrow, start: bound(left) },
  ];

  const result = scaleFigures(
    items,
    { x: 0, y: 0, w: 100, h: 80 },
    { x: 10, y: 20, w: 200, h: 40 },
  );

  expect(result).toMatchObject([
    { x: 10, y: 20, w: 160, h: 40 },
    { x: 50, y: 40 },
    { x: 50, y: 40, w: 40 },
    { start: bound(left), end: free(210, 20) },
  ]);
  expect(result[1]).not.toHaveProperty("w");
});
