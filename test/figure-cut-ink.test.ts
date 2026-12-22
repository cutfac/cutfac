import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import "./renderEnglish.ts";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { CutFigure } from "../src/core/cutFigure.ts";
import { cutFigureToGeom } from "../src/core/figureAdapt.ts";
import type { FigureColor, FigureGeom } from "../src/core/figureModel.ts";
import { DEFAULT_FIGURE_STYLE } from "../src/core/figureModel.ts";
import { CutFiguresView } from "../web/src/components/editor/figures/cut-figures-view.tsx";
import { startText } from "../web/src/components/editor/figures/figure-apply.ts";
import { figureEngine } from "../web/src/components/editor/figures/figure-engine.ts";
import {
  figureFill,
  figureHalo,
  figureStroke,
} from "../web/src/components/editor/figures/figure-palette.ts";
import { cutFrame, lookupOf } from "../web/src/components/editor/figures/figure-resolve.ts";
import type { GestureSpace } from "../web/src/components/editor/figures/figure-session.ts";
import { FigureTextEditor } from "../web/src/components/editor/figures/figure-text-editor.tsx";
import {
  DEFAULT_CUT_FIGURE_STYLE,
  figureTools,
  setSpaceStyle,
  styleForSpace,
} from "../web/src/components/editor/figures/figure-tools.ts";
import { FigureGraphic } from "../web/src/components/editor/figures/figure-view.tsx";

const COLORS = [
  "ink",
  "grey",
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "violet",
] as const satisfies readonly FigureColor[];

afterEach(() => {
  figureEngine.reset();
  figureTools.reset();
  figureTools.set({ style: DEFAULT_FIGURE_STYLE, cutStyle: DEFAULT_CUT_FIGURE_STYLE });
});

test("every figure color gets a cut halo, while only ink switches to the cut's own ink", () => {
  for (const color of COLORS) {
    expect(figureHalo(color, "cut")).toBeDefined();
    expect(figureHalo(color, "canvas")).toBeUndefined();
  }

  expect(figureStroke("ink", "cut")).toBe("var(--figure-cut-ink)");
  expect(figureStroke("ink", "canvas")).toBe("var(--figure-ink)");
  expect(figureStroke("red", "cut")).toBe("var(--figure-red)");
  expect(figureStroke("yellow", "cut")).toBe("var(--figure-yellow)");
});

test("a cut-ink fill never mixes in the page background, so it can't follow the theme", () => {
  for (const fill of ["semi", "solid"] as const) {
    expect(figureFill("ink", fill, "cut")).toContain("--figure-cut-ink");
    expect(figureFill("ink", fill, "cut")).not.toContain("--background");
  }

  expect(figureFill("red", "solid", "cut")).toBe(figureFill("red", "solid", "canvas"));
});

test("every variable cut ink paints with is set once, for both themes alike", () => {
  const css = readFileSync(new URL("../web/src/styles.css", import.meta.url), "utf8");
  const halo = figureHalo("ink", "cut");
  const used = [figureStroke("ink", "cut"), halo?.color, halo?.opacity].join(" ");
  const names = [...used.matchAll(/var\((--[\w-]+)\)/g)].map(([, name]) => name ?? "");

  expect(names).toHaveLength(3);

  for (const name of names) expect(css.split(`${name}:`)).toHaveLength(2);
});

const render = (figure: CutFigure) =>
  renderToStaticMarkup(createElement(CutFiguresView, { figures: [figure], ratio: 16 / 9 }));

const painted = (markup: string, paint: string) =>
  [...markup.matchAll(/<\w+ [^>]*>/g)].flatMap(([tag]) => (tag.includes(paint) ? [tag] : []));

const halo = 'stroke="var(--figure-cut-halo)"';

const textFills = (markup: string) =>
  [...markup.matchAll(/<text [^>]*fill="([^"]+)"/g)].map(([, fill]) => fill);

test("a cut's ink figures draw over a halo behind them", () => {
  const box = render({ id: "box", kind: "rect", x: 0.1, y: 0.1, w: 0.4, h: 0.3, text: "구도" });

  expect(box.indexOf(halo)).toBeGreaterThan(-1);
  expect(box.indexOf(halo)).toBeLessThan(box.indexOf('stroke="var(--figure-cut-ink)"'));
  expect(painted(box, 'fill="var(--figure-cut-halo)"').map((tag) => tag.slice(0, 5))).toEqual([
    "<text",
  ]);

  const words = render({ id: "words", kind: "text", x: 0.5, y: 0.5, text: "Look" });

  expect(textFills(words)).toEqual(["var(--figure-cut-halo)", "var(--figure-cut-ink)"]);
});

test("colored cut figures draw the same halo behind their own color, in strokes, labels and text", () => {
  for (const color of ["red", "yellow"] as const) {
    const box = render({
      id: "box",
      kind: "rect",
      x: 0.1,
      y: 0.1,
      w: 0.4,
      h: 0.3,
      color,
      text: "구도",
    });

    expect(box.indexOf(halo)).toBeGreaterThan(-1);
    expect(box.indexOf(halo)).toBeLessThan(box.indexOf(`stroke="var(--figure-${color})"`));
    expect(textFills(box)).toEqual(["var(--figure-cut-halo)", `var(--figure-${color})`]);
    expect(box).not.toContain("--figure-cut-ink");
  }

  const words = render({
    id: "words",
    kind: "text",
    x: 0.5,
    y: 0.5,
    color: "yellow",
    text: "Look",
  });

  expect(textFills(words)).toEqual(["var(--figure-cut-halo)", "var(--figure-yellow)"]);

  const arrow = render({
    id: "arrow",
    kind: "arrow",
    color: "blue",
    start: { x: 0.1, y: 0.5 },
    end: { x: 0.8, y: 0.5 },
  });

  expect(arrow.indexOf(halo)).toBeGreaterThan(-1);
  expect(arrow.indexOf(halo)).toBeLessThan(arrow.indexOf('stroke="var(--figure-blue)"'));
  expect(arrow).not.toContain("--figure-cut-ink");
});

test("an arrow's halo is one path for shaft and head, so it doesn't darken where they meet", () => {
  const markup = render({
    id: "arrow",
    kind: "arrow",
    start: { x: 0.1, y: 0.5 },
    end: { x: 0.8, y: 0.5 },
  });

  const halos = painted(markup, halo);

  expect(halos).toHaveLength(1);
  expect(halos[0]?.match(/M /g)).toHaveLength(2);
});

test("ink on the canvas keeps following the theme, with no halo", () => {
  const geom: FigureGeom = {
    id: "box",
    kind: "rect",
    style: DEFAULT_FIGURE_STYLE,
    x: 0,
    y: 0,
    w: 80,
    h: 40,
  };

  const markup = renderToStaticMarkup(
    createElement(
      "svg",
      null,
      createElement(FigureGraphic, { geom, resolved: undefined, halo: "white", hideText: false }),
    ),
  );

  expect(markup).toContain('stroke="var(--figure-ink)"');
  expect(markup).not.toContain("--figure-cut");
});

const space = (kind: "canvas" | "cut"): GestureSpace => ({
  key: kind === "cut" ? { kind: "cut", shotId: "shot" } : { kind: "canvas" },
  scale: 1,
  frame: kind === "cut" ? { width: 240, height: 135 } : undefined,
  figures: [],
  targets: [],
  stored: new Map(),
  items: new Map(),
  toSpace: (point) => point,
});

test("a live text editor on a colored cut figure paints the same halo behind its text", async () => {
  const { renderEnglish } = await import("./renderEnglish.ts");
  const frame = cutFrame(16 / 9);

  const geom = cutFigureToGeom(
    { id: "red", kind: "rect", x: 0.1, y: 0.1, w: 0.4, h: 0.3, color: "red", text: "구도" },
    frame,
  );

  const markup = renderEnglish(
    createElement(FigureTextEditor, {
      target: {
        space: { kind: "cut", shotId: "shot" },
        geom,
        draft: false,
        lookup: lookupOf([]),
        frame,
      },
      resolved: undefined,
      unit: 1,
    }),
  );

  expect(markup).toContain("--halo:var(--figure-cut-halo)");
  expect(markup).toContain("--ink:var(--figure-red)");
});

test("canvas style changes never leak into a cut, and cut style changes stay in the cut", () => {
  expect(styleForSpace(figureTools.get(), "canvas")).toEqual(DEFAULT_FIGURE_STYLE);
  expect(styleForSpace(figureTools.get(), "cut")).toEqual({ ...DEFAULT_FIGURE_STYLE, size: "s" });

  setSpaceStyle("canvas", { size: "xl" });
  expect(styleForSpace(figureTools.get(), "canvas").size).toBe("xl");
  expect(styleForSpace(figureTools.get(), "cut").size).toBe("s");

  setSpaceStyle("cut", { size: "l", color: "red" });
  expect(styleForSpace(figureTools.get(), "cut")).toEqual({
    ...DEFAULT_FIGURE_STYLE,
    size: "l",
    color: "red",
  });
  expect(styleForSpace(figureTools.get(), "canvas")).toEqual({
    ...DEFAULT_FIGURE_STYLE,
    size: "xl",
  });
});

test("a new text starts with the style of the space it is placed in", () => {
  setSpaceStyle("canvas", { color: "blue", size: "l" });
  setSpaceStyle("cut", { color: "yellow", size: "s" });

  startText(space("cut"), { x: 10, y: 10 });
  expect(figureEngine.draft()?.geom.style).toEqual({
    ...DEFAULT_FIGURE_STYLE,
    color: "yellow",
    size: "s",
  });

  startText(space("canvas"), { x: 10, y: 10 });
  expect(figureEngine.draft()?.geom.style).toEqual({
    ...DEFAULT_FIGURE_STYLE,
    color: "blue",
    size: "l",
  });
});
