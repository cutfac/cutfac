import { expect, test } from "bun:test";

import {
  canvasFigureToGeom,
  cutFigureToGeom,
  geomToCanvasFigure,
  geomToCutFigure,
  storedFigureBounds,
} from "../src/core/figureAdapt.ts";

const frame = { width: 240, height: 120 };

test("normalizing a reversed canvas arrow preserves absolute points and both kinds of binding", () => {
  const geom = {
    id: "a",
    kind: "arrow",
    bend: -20,
    start: { point: { x: 80, y: -40 }, bind: { target: { item: "note" } } },
    end: {
      point: { x: -20, y: 45 },
      bind: { target: { row: "row", cut: "shot" }, anchor: { x: 0, y: 0.25 }, exact: true },
    },
    style: { color: "blue", size: "s", fill: "none" },
  } as const;

  const item = geomToCanvasFigure(geom, 8);
  expect(item).toMatchObject({
    x: -20,
    y: -40,
    rev: 8,
    start: { x: 100, y: 0, bind: { to: "note" } },
    end: {
      x: 0,
      y: 85,
      bind: { to: { row: "row", cut: "shot" }, at: { x: 0, y: 0.25 }, exact: true },
    },
  });
  expect(canvasFigureToGeom(item)).toEqual(geom);
});

test("cut points use separate frame axes, while bend uses width and the binding anchor stays fractional", () => {
  const arrow = {
    id: "a",
    kind: "arrow",
    bend: -0.25,
    start: { x: -0.5, y: 0.5, to: "head", at: { x: 0.5, y: 1 }, exact: true },
    end: { x: 1, y: 0.75 },
  } as const;

  const geom = cutFigureToGeom(arrow, frame);
  expect(geom).toMatchObject({
    start: {
      point: { x: -120, y: 60 },
      bind: { target: { item: "head" }, anchor: { x: 0.5, y: 1 }, exact: true },
    },
    end: { point: { x: 240, y: 90 } },
    bend: -60,
  });
  expect(geomToCutFigure(geom, frame)).toEqual(arrow);
});

test("default style is usable in geometry but omitted from both storage formats", () => {
  const box = { id: "head", kind: "ellipse", x: 0, y: 0.25, w: 0.5, h: 0.5 } as const;
  const geom = cutFigureToGeom(box, frame);
  expect(geom.style).toEqual({ color: "ink", size: "m", fill: "none" });
  expect(geomToCutFigure(geom, frame)).toEqual(box);
  expect(geomToCanvasFigure(geom)).toEqual({
    id: "head",
    kind: "ellipse",
    x: 0,
    y: 30,
    w: 120,
    h: 60,
  });
});

test("stored bounds include negative terminal offsets and leave a horizontal line measurable", () => {
  expect(
    storedFigureBounds({
      id: "l",
      kind: "line",
      x: 15,
      y: 30,
      start: { x: 8, y: -5 },
      end: { x: -18, y: -5 },
    }),
  ).toEqual({ x: -3, y: 25, w: 26, h: 1 });
});
