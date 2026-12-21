import { expect, test } from "bun:test";

import { act, createElement } from "react";

import type { ItemDetail } from "../web/src/api.ts";
import { board, type FakeElement, installFakeWindow, main } from "./canvasWindowDom.ts";
import { asksFor, fakeServer, item, live, noLocks, noop } from "./canvasWindowFilmRow.ts";
import { settle } from "./canvasWindowPlanning.ts";

installFakeWindow();

const video = { name: live.film.output, kind: "video" as const, size: 1, mtime: 1 };

const film = { ...live, id: item.id, dir: item.dir };

const shown: ItemDetail = {
  ...item,
  media: [video],
  history: {
    cursor: 1,
    entries: [
      {
        kind: "details",
        id: "rename",
        at: "2026-12-01T00:00:00.000Z",
        before: { title: "Video" },
        after: { title: "Door" },
      },
    ],
    versions: [],
    heads: {},
  },
};

function controls(root: FakeElement): FakeElement[] {
  return root.children.flatMap((node) => [node, ...controls(node)]);
}

test("the editor keeps its controls enabled and sends video Undo with the canvas in its own window", async () => {
  const { CanvasDetachContext } = await import("../web/src/components/editor/canvas-window.tsx");
  const { useItemCanvas } = await import("../web/src/components/editor/item-canvas.ts");
  const { Toolbar } = await import("../web/src/components/editor/item-toolbar.tsx");
  const { CompositionBar } = await import("../web/src/components/editor/composition.tsx");
  const { useClipEditing } = await import("../web/src/components/editor/use-clip-editing.ts");
  const { useItemHistory } = await import("../web/src/components/editor/use-item-history.ts");
  const { MediaStrip } = await import("../web/src/components/editor/item-media.tsx");
  const { Details } = await import("../web/src/components/editor/details.tsx");
  const { session, render, unmount } = await board(shown);

  const server = fakeServer((input) =>
    asksFor(input, "history/undo") ? Promise.resolve(Response.json(shown)) : undefined,
  );

  const seen: Array<ReturnType<typeof useItemCanvas>> = [];
  const { player } = session;
  player.seekOnLoad(0.5);
  player.updateComposition(1, 16 / 9, 1 / 30);
  session.set("storyPick", { id: "plan", index: 0, version: "v1" });

  function Editor() {
    const canvas = useItemCanvas(shown, session.getRun(), noLocks, noop);
    seen.push(canvas);
    const clips = useClipEditing(shown, film, undefined, false, noop);
    const history = useItemHistory(noop, shown, undefined, (doc) => doc, noop);

    return createElement(
      CanvasDetachContext,
      { value: canvas.detach },
      createElement(Toolbar, {
        item: shown,
        media: undefined,
        live: film,
        running: false,
        editing: false,
        locked: false,
        planning: false,
        agent: undefined,
        asking: undefined,
        versions: false,
        onItem: noop,
        onEdit: (command) => history.step(command, shown.id),
        onVersions: noop,
        onShortcuts: noop,
      }),
      createElement(CompositionBar, {
        doc: film,
        error: undefined,
        player,
        clips,
        onSelect: noop,
        onFilm: noop,
        locked: false,
      }),
      createElement(MediaStrip, {
        item: shown,
        onItem: noop,
        onUploaded: noop,
        shown: video,
        files: shown.media,
        draft: undefined,
        waiting: false,
        poster: undefined,
        onPick: noop,
      }),
      createElement(Details, { item: shown, onItem: noop }),
    );
  }

  try {
    await render(createElement(Editor));
    await act(() => seen.at(-1)!.detach.open());
    expect(seen.at(-1)!.child).toBeDefined();
    const host = main.document.body.children.at(-1)!;

    const fields = controls(host).filter((node) =>
      ["button", "input", "textarea"].includes(node.localName),
    );

    const enabled = (name: string) => {
      const field = fields.find((node) =>
        ["aria-label", "title", "id"].some((attr) => node.getAttribute(attr) === name),
      );

      expect(field, name).toBeDefined();
      expect(field!.hasAttribute("disabled") || field!.hasAttribute("readOnly"), name).toBe(false);

      return field!;
    };

    const undo = enabled("Undo");
    enabled("Split at playhead");
    enabled("Edit caption");
    enabled("item-title");
    enabled("Add a video or image");
    const click = new Event("click", { bubbles: true });
    Object.defineProperty(click, "target", { value: undo });
    await act(() => {
      host.dispatchEvent(click);
    });
    await settle();
    expect(server.mock.calls.filter(([url]) => asksFor(url, "history/undo"))).toHaveLength(1);
  } finally {
    await unmount();
    server.mockRestore();
  }
});
