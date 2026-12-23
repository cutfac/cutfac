import { afterEach, expect, test } from "bun:test";

import { Option } from "effect";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import type { CanvasHintOverlayProps } from "../web/src/components/editor/canvas-hint-overlay.tsx";
import type { CanvasHintKind } from "../web/src/lib/canvas-hint.ts";
import { FakeElement, installFakeWindow, main, type FakeNode } from "./canvasWindowDom.ts";

installFakeWindow();

const base: CanvasHintOverlayProps = {
  hint: Option.none<CanvasHintKind>(),
  previewing: false,
  blank: true,
  items: [],
  shotCount: 0,
  pan: false,
  marking: false,
  dropping: false,
  comparing: false,
};

function elements(root: FakeElement): FakeElement[] {
  return root.children.flatMap((child) => [child, ...elements(child)]);
}

function classes(element: FakeElement): string[] {
  return (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

function ignoresPointer(element: FakeElement): boolean {
  for (let node: FakeNode | null = element; node !== null; node = node.parentNode) {
    if (node instanceof FakeElement && classes(node).includes("pointer-events-none")) return true;
  }

  return false;
}

async function renderOverlay() {
  const { CanvasHintOverlay } =
    await import("../web/src/components/editor/canvas-hint-overlay.tsx");

  const host = main.document.body.appendChild(main.document.createElement("div"));
  const container: Pick<Element, "nodeType"> = host;
  // SAFETY: React's createRoot only uses the DOM interface the fake DOM implements.
  const root = createRoot(container as Element);

  const draw = (props: Partial<CanvasHintOverlayProps> = {}) =>
    act(async () => {
      root.render(createElement(CanvasHintOverlay, { ...base, ...props }));
    });

  await draw();

  return {
    host,
    draw,
    hint: () => elements(host).find((node) => node.hasAttribute("data-blank-canvas-hint")),
    notice: () =>
      elements(host).find(
        (node) => node.localName === "p" && !node.hasAttribute("data-blank-canvas-hint"),
      ),
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

afterEach(async () => {
  const { figureTools } = await import("../web/src/components/editor/figures/figure-tools.ts");
  figureTools.reset();
});

test("an empty blank canvas shows the localized non-blocking hint", async () => {
  const i18n = await import("../web/src/i18n/index.ts");
  const previous = i18n.currentLocale();
  const view = await renderOverlay();

  try {
    for (const [locale, text] of [
      ["en", "N for note · R for shape · Add references below"],
      ["ko", "N으로 메모 · R로 도형 · 아래에서 참고 자료 추가"],
    ] as const) {
      await act(async () => i18n.setLocale(locale));
      const hint = view.hint();

      expect(hint).toBeDefined();
      expect(hint?.textContent).toBe(text);
      expect(hint?.hasAttribute("data-blank-canvas-hint")).toBe(true);
      expect(ignoresPointer(hint!)).toBe(true);
      expect(classes(hint!)).toContain("text-muted-foreground");
      expect(classes(hint!).some((token) => token.startsWith("text-muted-foreground/"))).toBe(
        false,
      );
      expect(classes(hint!)).toContain("select-none");
      expect(
        elements(view.host).some((node) => classes(node).includes("pointer-events-auto")),
      ).toBe(false);
      expect(elements(view.host).some((node) => classes(node).includes("cursor-pointer"))).toBe(
        false,
      );
    }
  } finally {
    await view.close();
    await act(async () => i18n.setLocale(previous));
  }
});

test("an armed drawing tool, gesture, drag, or edit hides the blank hint until it ends", async () => {
  const { figureTools } = await import("../web/src/components/editor/figures/figure-tools.ts");
  const view = await renderOverlay();

  const setTools = (patch: Parameters<typeof figureTools.set>[0]) =>
    act(async () => figureTools.set(patch));

  const resetTools = () =>
    setTools({ tool: undefined, gesture: false, drag: undefined, editing: undefined });

  try {
    expect(view.hint()).toBeDefined();

    for (const [state, patch] of [
      ["armed drawing tool", { tool: "rect" as const }],
      ["gesture", { gesture: true }],
      ["drag", { drag: { ids: ["rect"], dx: 4, dy: 4 } }],
      ["edit", { editing: { space: { kind: "canvas" as const }, id: "note" } }],
    ] as const) {
      await resetTools();
      await setTools(patch);
      expect({ state, shown: view.hint() !== undefined }).toEqual({ state, shown: false });
      await resetTools();
      expect(view.hint()).toBeDefined();
    }
  } finally {
    await view.close();
  }
});

test("the board hint shows instructions, validation errors, and preview guidance", async () => {
  const { en } = await import("../web/src/i18n/en.tsx");
  const i18n = await import("../web/src/i18n/index.ts");
  const previous = i18n.currentLocale();
  const view = await renderOverlay();

  try {
    await act(async () => i18n.setLocale("en"));

    await view.draw({
      hint: Option.some("instructions"),
      blank: false,
      items: [{ kind: "note" }],
      shotCount: 2,
    });
    const instructions = view.notice();

    expect(instructions?.textContent).toBe(en.story.instructions);
    expect(ignoresPointer(instructions!)).toBe(true);
    expect(view.hint()).toBeUndefined();

    await view.draw({ hint: Option.some("invalid") });
    const invalid = view.notice();

    expect(invalid?.textContent).toBe(en.story.invalid);
    expect(ignoresPointer(invalid!)).toBe(false);
    expect(classes(invalid!)).toContain("select-text");

    await view.draw({ hint: Option.some("markHere"), previewing: true });
    const preview = view.notice();

    expect(preview?.textContent).toBe(en.story.markHere);
    expect(ignoresPointer(preview!)).toBe(true);

    await view.draw({ hint: Option.none<CanvasHintKind>(), blank: false });
    expect(view.hint()).toBeUndefined();
    expect(view.notice()).toBeUndefined();
  } finally {
    await view.close();
    await act(async () => i18n.setLocale(previous));
  }
});
