import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { CutFigure } from "../src/core/cutFigure.ts";
import type { FigureGeom } from "../src/core/figureModel.ts";
import { DEFAULT_FIGURE_STYLE } from "../src/core/figureModel.ts";
import { CutFiguresView } from "../web/src/components/editor/figures/cut-figures-view.tsx";
import {
  figureFill,
  figureHalo,
  figureStroke,
} from "../web/src/components/editor/figures/figure-palette.ts";
import { FigureGraphic } from "../web/src/components/editor/figures/figure-view.tsx";

test("ink in a cut is the cut's own ink with a halo; on the canvas, and for other colors, it is not", () => {
  expect(figureStroke("ink", "cut")).toBe("var(--figure-cut-ink)");
  expect(figureHalo("ink", "cut")).toBeDefined();

  expect([figureStroke("ink", "canvas"), figureHalo("ink", "canvas")]).toEqual([
    "var(--figure-ink)",
    undefined,
  ]);

  expect([figureStroke("red", "cut"), figureHalo("red", "cut")]).toEqual([
    "var(--figure-red)",
    undefined,
  ]);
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

test("a cut's ink figures draw over a halo behind them, and its other colors draw as before", () => {
  const box = render({ id: "box", kind: "rect", x: 0.1, y: 0.1, w: 0.4, h: 0.3, text: "구도" });

  expect(box.indexOf(halo)).toBeGreaterThan(-1);
  expect(box.indexOf(halo)).toBeLessThan(box.indexOf('stroke="var(--figure-cut-ink)"'));
  expect(painted(box, 'fill="var(--figure-cut-halo)"').map((tag) => tag.slice(0, 5))).toEqual([
    "<text",
  ]);

  const words = render({ id: "words", kind: "text", x: 0.5, y: 0.5, text: "Look" });
  const texts = [...words.matchAll(/<text [^>]*fill="([^"]+)"/g)].map(([, fill]) => fill);

  expect(texts).toEqual(["var(--figure-cut-halo)", "var(--figure-cut-ink)"]);

  const red = render({ id: "red", kind: "rect", x: 0.1, y: 0.1, w: 0.4, h: 0.3, color: "red" });

  expect(red).not.toContain("--figure-cut");
  expect(red).toContain('stroke="var(--figure-red)"');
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
