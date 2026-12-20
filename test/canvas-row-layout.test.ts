import { expect, test } from "bun:test";

import {
  readableFontSize,
  ROW_TITLE_FONT,
  ROW_TITLE_MIN_SCREEN_FONT,
  rowSize,
} from "../web/src/components/editor/canvas-board.ts";
import { rowHeaderLayout } from "../web/src/components/editor/canvas-row-layout.ts";
import { en } from "../web/src/i18n/en.tsx";
import { ko } from "../web/src/i18n/ko.tsx";

function headerLayoutFor(locale: "en" | "ko", cuts: number, zoom: number, withApply: boolean) {
  const m = locale === "en" ? en : ko;
  const c = m.canvas;
  const cr = m.creative;

  return rowHeaderLayout({
    width: rowSize(cuts).width * zoom,
    zoom,
    titleFont: readableFontSize(zoom, ROW_TITLE_FONT, ROW_TITLE_MIN_SCREEN_FONT),
    grip: true,
    forceControlsToolbar: zoom < 0.8,
    texts: {
      originBadge: `${c.origins.duplicate} · ${c.originFrom(cr.version(2))}`,
      tempLabel: undefined,
      workingLabel: cr.current,
      viewingLabel: undefined,
      applyingLabel: undefined,
      applyLabel: withApply ? c.applyRowChanges(2) : undefined,
      applyCompactLabel: withApply ? c.applyRowChangesShort(2) : undefined,
      workingRowLabel: undefined,
      missingLabel: undefined,
      bringOverLabel: undefined,
      placeLabel: undefined,
      duplicateLabel: c.duplicateRow,
      removeLabel: c.removeRow,
      statsLabel: `${2 * cuts}${m.story.seconds} · ${cuts}${m.story.shots}`,
      versionLabel: cr.version(12),
      chips: [],
    },
  });
}

test("a narrow header moves row controls to the toolbar and compacts the apply label", () => {
  expect(headerLayoutFor("en", 2, 1, true)).toMatchObject({ controls: "toolbar", stats: false });
  expect(headerLayoutFor("ko", 2, 1, true).stats).toBe(false);
  expect(headerLayoutFor("en", 2, 0.66, true)).toMatchObject({
    controls: "toolbar",
    stats: false,
    compactPrimary: true,
  });
  expect(headerLayoutFor("ko", 2, 0.8, false).stats).toBe(false);
  expect(headerLayoutFor("en", 7, 1, true)).toEqual({
    controls: "header",
    extras: "header",
    stats: true,
    badges: true,
    compactPrimary: false,
  });
});

test("when even a short apply button would cover the title it floats with the row controls", () => {
  for (const locale of ["ko", "en"] as const) {
    expect(headerLayoutFor(locale, 1, 0.43, true)).toMatchObject({
      controls: "toolbar",
      floatPrimary: true,
    });
  }
});
