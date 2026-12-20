import { describe, expect, test } from "bun:test";

import { createElement } from "react";

import { en } from "../web/src/i18n/en.tsx";
import { renderEnglish } from "./renderEnglish.ts";

const { CanvasRowHeader } = await import("../web/src/components/editor/canvas-row-header.tsx");

const { CanvasRowControls } = await import("../web/src/components/editor/canvas-row-controls.tsx");

const noop = () => {};

function renderHeader(overrides: Partial<Parameters<typeof CanvasRowHeader>[0]> = {}) {
  return renderEnglish(
    createElement(CanvasRowHeader, {
      kind: "temp",
      row: undefined,
      title: "A row",
      rename: undefined,
      detailed: true,
      painted: 1,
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

  test("a viewed row keeps one version label and pending actions without hover", () => {
    const html = renderHeader({ detailed: false, versionLabel: "v5" });

    expect(html.match(/v5/g)).toHaveLength(1);
    expect(html).toContain("Viewing v5");
    expect(html).not.toContain(en.canvas.tempRow);
    expect(html).not.toContain("Copy · from v2");
    expect(html).not.toContain(en.story.color);
    expectOrder(html, [
      en.canvas.applyRowChanges(2),
      en.creative.currentVersion,
      en.canvas.bringOver,
    ]);
  });

  test("only inactive rows repeat bar totals; the shown row still reports frame progress", () => {
    const html = renderHeader({ versionLabel: "v5" });
    const totals = `6${en.story.seconds} · 2${en.story.shots}`;

    expect(html).toContain(`${en.story.color} 1/2`);
    expect(renderHeader({ painted: 0 })).not.toContain(en.story.color);
    expect(html).not.toContain(totals);
    expect(html.match(/v5/g)).toHaveLength(1);
    expect(renderHeader({ kind: "inactive", viewing: false })).toContain(totals);
  });

  test("status badges are plain text and the working dot has an accessible name", () => {
    const html = renderHeader();
    const texts = buttonTexts(html);

    for (const badge of [
      en.canvas.tempRow,
      en.canvas.viewing(undefined),
      en.creative.current,
      "Copy · from v2",
    ])
      expect(texts.some((text) => text.includes(badge))).toBe(false);
    expect(html).toContain(`>${en.canvas.tempRow}<`);
    expect(html).toContain(`>${en.canvas.viewing(undefined)}<`);
    const working = renderHeader({ viewing: false, working: true, detailed: false });
    expect(working).toContain(`aria-label="${en.creative.current}"`);
    expect(working).toContain(`title="${en.creative.current}"`);
    expect(working).not.toContain(`>${en.creative.current}<`);
  });
});
