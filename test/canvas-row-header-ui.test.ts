import { describe, expect, mock, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { en } from "../web/src/i18n/en.tsx";
import { isLocale, LOCALES, LOCALE_NAMES } from "../web/src/i18n/locale.ts";

mock.module("../web/src/i18n/index.ts", () => ({
  isLocale,
  LOCALES,
  LOCALE_NAMES,
  setLocale: () => {},
  useLocale: () => "en",
  useMessages: () => en,
  currentLocale: () => "en",
  messages: () => en,
}));

const { CanvasRowHeader } = await import("../web/src/components/editor/canvas-row-header.tsx");

const { CanvasRowControls } = await import("../web/src/components/editor/canvas-row-controls.tsx");

const noop = () => {};

function renderHeader(overrides: Partial<Parameters<typeof CanvasRowHeader>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(CanvasRowHeader, {
      kind: "temp",
      row: undefined,
      title: "A row",
      titleFont: 14,
      titleScaled: false,
      canDrag: false,
      rowActions: true,
      working: false,
      viewing: true,
      versionLabel: undefined,
      originBadge: "Copy · from v2",
      total: 6,
      shotCount: 2,
      missing: { count: 1, fromLabel: "v9" },
      changed: 2,
      applying: undefined,
      actionsDisabled: false,
      layout: {
        controls: "header",
        extras: "header",
        stats: true,
        badges: true,
        compactPrimary: false,
      },
      controls: createElement(CanvasRowControls, {
        place: noop,
        duplicate: noop,
        remove: noop,
        canRemove: true,
        locked: false,
        forking: false,
      }),
      onBringOver: noop,
      onSelectWorking: noop,
      onApply: noop,
      ...overrides,
    }),
  );
}

function buttonTexts(html: string): string[] {
  return [...html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map((match) =>
    match[1]!.replace(/<[^>]*>/g, "").trim(),
  );
}

function expectOrder(html: string, texts: readonly string[]) {
  let previous = -1;

  for (const text of texts) {
    const index = html.indexOf(text);

    expect(index).toBeGreaterThan(previous);
    previous = index;
  }
}

describe("canvas row header actions", () => {
  test("every action is a button with visible text, apply first, then bring over, then row controls", () => {
    const html = renderHeader();
    const texts = buttonTexts(html);

    expect(texts).toHaveLength(6);
    expect(texts.every((text) => text.length > 0)).toBe(true);
    expectOrder(html, [
      en.canvas.applyRowChanges(2),
      en.creative.currentVersion,
      en.canvas.bringOver,
      en.canvas.placeOnCanvas,
      en.canvas.duplicateRow,
      en.canvas.removeRow,
    ]);
  });

  test("without changed cuts the working row action comes first, before bring over and row controls", () => {
    const html = renderHeader({
      changed: 0,
      controls: createElement(CanvasRowControls, {
        place: undefined,
        duplicate: noop,
        remove: noop,
        canRemove: true,
        locked: false,
        forking: false,
      }),
    });

    const texts = buttonTexts(html);

    expect(texts).toHaveLength(4);
    expect(texts.every((text) => text.length > 0)).toBe(true);
    expect(html).not.toContain(en.canvas.applyRowChanges(1));
    expectOrder(html, [
      en.creative.currentVersion,
      en.canvas.bringOver,
      en.canvas.duplicateRow,
      en.canvas.removeRow,
    ]);
  });

  test("while cuts apply, the header shows them with a spinner and hides the apply button", () => {
    const html = renderHeader({ applying: [2, 6] });

    expect(html).toContain(en.canvas.applyingCuts([2, 6]));
    expect(html).toContain('data-slot="spinner"');
    expect(html).not.toContain(en.canvas.applyRowChanges(2));
    expect(buttonTexts(html).some((text) => text.includes(en.canvas.applyingCuts([2, 6])))).toBe(
      false,
    );
  });

  test("a compact layout shortens the apply label with the full words as its tooltip", () => {
    const html = renderHeader({
      layout: {
        controls: "toolbar",
        extras: "header",
        stats: false,
        badges: true,
        compactPrimary: true,
      },
      controls: undefined,
      versionLabel: "v12",
    });

    const full = en.canvas.applyRowChanges(2);

    expect(html).toContain(`>${en.canvas.applyRowChangesShort(2)}<`);
    expect(html).toContain(`title="${full}"`);
    expect(html).toContain(`aria-label="${full}"`);
    expect(html).not.toContain("6s · 2 shots");
    expect(html).not.toContain('title="v12"');
  });

  test("header controls take pointer events only when row actions are allowed", () => {
    const allowed = renderHeader({ rowActions: true });
    const held = renderHeader({ rowActions: false });

    expect(allowed).toContain("pointer-events-auto");
    expect(held).not.toContain("pointer-events-auto");
    expect(allowed.match(/<header\b[^>]*>/)?.[0] ?? "").not.toContain("pointer-events-auto");
  });

  test("status badges are plain text and not buttons", () => {
    const html = renderHeader({ working: true });
    const texts = buttonTexts(html);

    for (const badge of [
      en.canvas.tempRow,
      en.canvas.viewing,
      en.creative.current,
      "Copy · from v2",
    ])
      expect(texts.some((text) => text.includes(badge))).toBe(false);
    expect(html).toContain(`>${en.canvas.tempRow}<`);
    expect(html).toContain(`>${en.canvas.viewing}<`);
    expect(html).toContain(`>${en.creative.current}<`);
  });
});
