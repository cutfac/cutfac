import { expect, spyOn, test } from "bun:test";

import { createElement } from "react";

import { addCaption } from "../web/src/lib/caption-edit.ts";
import type { LiveFilm } from "../web/src/lib/composition-preview.ts";
import { EditorContext } from "../web/src/lib/editor-context.ts";
import * as editor from "../web/src/lib/editor-session.ts";
import { testApiUrl } from "./boardApiLocation.ts";
import { renderEnglish } from "./renderEnglish.ts";

const noop = () => {};

const base: LiveFilm = {
  id: "news",
  dir: "items/news",
  revision: "current",
  changes: [],
  assets: {},
  published: false,
  film: {
    version: 1,
    output: "news.mp4",
    width: 320,
    height: 180,
    fps: { num: 30, den: 1 },
    scenes: [{ id: "intro", frames: 90, background: "#101010", layers: [] }],
  },
};

test("history keeps the caption draft visible but locked until preview ends", async () => {
  const location = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.assign(globalThis, { location: testApiUrl() });

  const { CompositionBar } = await import("../web/src/components/editor/composition.tsx").finally(
    () => {
      if (location) Object.defineProperty(globalThis, "location", location);
      else Reflect.deleteProperty(globalThis, "location");
    },
  );

  const { useClipEditing } = await import("../web/src/components/editor/use-clip-editing.ts");
  const session = new editor.EditorSession();
  session.beginCaption(addCaption(base, {}, 0, "Unsaved title"));
  // Server rendering needs a snapshot instead of the browser subscription.
  using fields = spyOn(editor, "useSessionField");
  fields.mockImplementation((key) => [session.get(key), () => {}] as const);

  function Bar({ doc, past }: { doc: LiveFilm | undefined; past: boolean }) {
    const clips = useClipEditing(undefined, doc, undefined, past, noop);

    return createElement(CompositionBar, {
      doc,
      past,
      locked: past,
      clips,
      player: session.player,
      error: undefined,
      onFilm: noop,
      onSelect: noop,
    });
  }

  const render = (doc: LiveFilm | undefined, past: boolean) =>
    renderEnglish(
      createElement(EditorContext.Provider, { value: session }, createElement(Bar, { doc, past })),
    );

  for (const doc of [undefined, { ...base, revision: "previous" }, base]) {
    const preview = render(doc, true);
    expect(preview).toMatch(/<textarea[^>]*disabled=""[^>]*>Unsaved title<\/textarea>/);
    expect(preview).toContain("Apply</button>");
    expect(preview).not.toMatch(/<(?:button|input)\b(?![^>]* disabled="")/);
    expect(preview).toContain("earlier version");
  }

  const current = render(base, false);
  expect(current).toMatch(/<textarea(?![^>]* disabled="")[^>]*>Unsaved title<\/textarea>/);

  const apply = current
    .match(/<button\b.*?<\/button>/g)
    ?.find((button) => button.includes("Apply"));

  expect(apply).toBeDefined();
  expect(apply).not.toContain(' disabled=""');
});
