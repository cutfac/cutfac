import { expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { figureBounds } from "../src/core/figureGeometry.ts";
import { DEFAULT_FIGURE_STYLE as style, type FigureGeom } from "../src/core/figureModel.ts";
import { lookupOf } from "../web/src/components/editor/figures/figure-resolve.ts";
import { FigureSelection } from "../web/src/components/editor/figures/figure-selection.tsx";
import { figureMeasure } from "../web/src/components/editor/figures/figure-text.ts";

const words: FigureGeom = { id: "words", kind: "text", style, x: 40, y: 20, text: "구도" };

const lookup = lookupOf([]);

function handleCenters(scale: number): Map<string, number> {
  const props = {
    figures: [words],
    resolve: () => undefined,
    lookup,
    measure: figureMeasure,
    scale,
    handles: true,
    guides: [],
    highlight: undefined,
  };

  const markup = renderToStaticMarkup(
    createElement("svg", null, createElement(FigureSelection, props)),
  );

  const hits = markup.matchAll(
    /<rect x="([^"]+)" y="[^"]+" width="([^"]+)"[^>]*data-figure-handle="(\w+)"/g,
  );

  return new Map(
    [...hits].map(([, x, width, name]) => [name ?? "", Number(x) + Number(width) / 2]),
  );
}

test("a selected text's side handles stay eight screen pixels clear of its glyphs at any zoom", () => {
  const box = figureBounds(words, lookup, figureMeasure);

  for (const scale of [0.5, 2]) {
    const centers = handleCenters(scale);
    const gaps = [box.x - (centers.get("w") ?? box.x), (centers.get("e") ?? 0) - box.x - box.w];

    expect(gaps.map((gap) => gap * scale)).toEqual([8, 8]);
  }
});
