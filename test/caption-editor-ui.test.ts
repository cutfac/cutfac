import { expect, spyOn, test } from "bun:test";

import { act, createElement } from "react";

import { addCaption } from "../web/src/lib/caption-edit.ts";
import type { LiveFilm } from "../web/src/lib/composition-preview.ts";
import { EditorContext } from "../web/src/lib/editor-context.ts";
import * as editor from "../web/src/lib/editor-session.ts";
import { testApiUrl } from "./boardApiLocation.ts";
import { board, type FakeElement, installFakeWindow, main } from "./canvasWindowDom.ts";
import { episode } from "./editorTabsSupport.ts";
import { renderEnglish } from "./renderEnglish.ts";

const noop = () => {};

installFakeWindow();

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

for (const [scenario, title] of Object.entries({
  replay: "IME Enter replay neither applies a caption nor inserts a newline",
  dropped: "a dropped caption save leaves the draft editable",
  replaced: "a dropped caption save cannot resurrect the draft on a replacement item",
})) {
  test(title, async () => {
    const { CaptionEditor } = await import("../web/src/components/editor/caption-editor.tsx");
    const clips = await import("../web/src/lib/clip-edit.ts");
    const pending = Promise.withResolvers<undefined>();
    using save = spyOn(clips, "saveCommand").mockReturnValue(pending.promise);
    const { session, render, unmount } = await board(episode(base.id));
    const host = main.document.body.children.at(-1)!;
    const create = main.document.createElement.bind(main.document);
    let target: FakeElement | undefined;
    const buttons: FakeElement[] = [];

    using mocks = new DisposableStack();
    mocks.use(spyOn(main.document, "createElement")).mockImplementation((tag) => {
      const element = Object.assign(create(tag), {
        select: noop,
        attachEvent: noop,
        detachEvent: noop,
      });

      if (tag === "textarea") target = element;

      if (tag === "button") buttons.push(element);

      return element;
    });

    const draft = addCaption(base, {}, 0, "Unsaved title");
    session.beginCaption(draft);

    try {
      await render(
        createElement(CaptionEditor, { edit: draft, doc: base, past: false, onFilm: noop }),
      );

      if (scenario !== "replay") {
        const apply = buttons.find((button) => button.textContent === "Apply");
        await act(async () => {
          host.dispatchEvent(
            Object.defineProperty(new Event("click", { bubbles: true }), "target", {
              value: apply,
            }),
          );
        });
        expect(save).toHaveBeenCalledTimes(1);
        await act(async () => {
          if (scenario === "replaced") session.rememberItem(episode(base.id, "2026-12-23"));
          pending.resolve(undefined);
        });
        expect(session.get("caption")).toEqual(scenario === "replaced" ? undefined : draft);

        return;
      }

      Object.assign(target!, { value: draft.caption.text });

      const focus = (type: string) =>
        host.dispatchEvent(
          Object.defineProperty(new Event(type, { bubbles: true }), "target", { value: target }),
        );

      focus("focusin");
      const timeStamp = performance.now();

      for (const keyCode of [229, 13]) {
        const event = Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), {
          key: "Enter",
          keyCode,
          isComposing: keyCode === 229,
        });

        Object.defineProperties(event, {
          target: { value: target },
          timeStamp: { value: timeStamp },
        });
        await act(async () => {
          host.dispatchEvent(event);
        });
        expect(event.defaultPrevented).toBe(keyCode === 13);
      }

      focus("focusout");
      expect(save).not.toHaveBeenCalled();
      expect(session.get("caption")).toEqual(draft);
    } finally {
      await unmount();
    }
  });
}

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
