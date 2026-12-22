import { expect, spyOn, test } from "bun:test";

import { act, createElement } from "react";

import type { ItemDetail } from "../web/src/api.ts";
import { board, type FakeElement, installFakeWindow, main } from "./canvasWindowDom.ts";
import { asksFor, fakeServer, item, live, noLocks, noop, rowSaved } from "./canvasWindowFilmRow.ts";
import { accepted, controller, itemWith, page, settle } from "./canvasWindowPlanning.ts";

installFakeWindow();

const video = { name: live.film.output, kind: "video" as const, size: 1, mtime: 1 };

const shown: ItemDetail = {
  ...item,
  id: "editor-controls",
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

const film = { ...live, id: shown.id, dir: shown.dir };

function controls(root: FakeElement): FakeElement[] {
  return root.children.flatMap((node) => [node, ...controls(node)]);
}

const past = {
  id: "before",
  media: video.name,
  file: "edits/before.mp4",
  at: "2026-12-01T00:00:00.000Z",
  size: 1,
};

for (const action of ["preview", "split"]) {
  test(`the canvas refuses New row if a ${action} begins during its style check`, async () => {
    const { useDeriveFilmRow } = await import("../web/src/components/editor/film-row-button.tsx");
    const { useClipEditing } = await import("../web/src/components/editor/use-clip-editing.ts");
    const { useVersionPreview } = await import("../web/src/components/editor/history.tsx");
    const { useItemCanvas } = await import("../web/src/components/editor/item-canvas.ts");
    const { CanvasDetachContext } = await import("../web/src/components/editor/canvas-window.tsx");

    const initial = {
      ...shown,
      id: `row-during-${action}`,
      history: { ...shown.history, versions: [past] },
    };

    const { session, render, unmount } = await board(initial);
    const checking = Promise.withResolvers<Response>();
    const saving = Promise.withResolvers<Response>();

    const server = fakeServer((url) => {
      if (asksFor(url, "composition/command")) return saving.promise;

      if (asksFor(url, "composition")) return Promise.resolve(Response.json(live));

      if (asksFor(url, "style-check")) return checking.promise;

      if (String(url).includes("/api/item?")) return Promise.resolve(Response.json(initial));
    });

    const rows: Array<ReturnType<typeof useDeriveFilmRow>> = [];
    const editors: { detach: () => void; lock: () => void }[] = [];

    function Row() {
      rows.push(useDeriveFilmRow(initial));

      return null;
    }

    function Editor() {
      const clips = useClipEditing(initial, { ...film, id: initial.id }, undefined, false, noop);
      const versions = useVersionPreview(initial, session.player, noop);

      const canvas = useItemCanvas(initial, session.getRun(), {
        ...noLocks,
        editing: clips.pending,
        history: versions.open,
        preview: !!versions.preview,
      });

      const lock = () => {
        if (action === "split") clips.apply(() => ({ kind: "split", at: 15 }));
        else {
          versions.toggle();
          versions.show(past);
        }
      };

      editors.push({ detach: canvas.detach.open, lock });

      return createElement(CanvasDetachContext, { value: canvas.detach }, createElement(Row));
    }

    try {
      session.set("storyPick", { id: "plan", version: "v1", index: 0 });
      await render(createElement(Editor));
      await act(() => editors.at(-1)!.detach());
      expect(rows.at(-1)!.disabled).toBe(false);
      let done: Promise<void>;
      await act(async () => {
        done = rows.at(-1)!.deriveRow();
      });
      expect(server.mock.calls.some(([url]) => asksFor(url, "style-check"))).toBe(true);
      await act(() => editors.at(-1)!.lock());
      checking.resolve(new Response("{}", { status: 404 }));
      await act(() => done);
      const locked = rows.at(-1)!;
      await act(() => locked.deriveRow());
      expect({ disabled: locked.disabled, posted: rowSaved(server.mock.calls) }).toEqual({
        disabled: true,
        posted: false,
      });
    } finally {
      await act(async () => saving.resolve(Response.json({ ...live, revision: "split" })));
      await unmount();
      server.mockRestore();
    }
  });
}

const applyButton = () =>
  controls(main.document.body.children.at(-1)!).find(
    (node) => node.localName === "button" && node.textContent === "Apply",
  )!;

test("an open Apply dialog disables confirmation and cannot place a temporary row when locked", async () => {
  const { api } = await import("../web/src/api.ts");
  const { AdoptDialogHost } = await import("../web/src/components/editor/adopt-flow.tsx");
  const { requestAdopt, clearAdopt } = await import("../web/src/lib/adopt-store.ts");
  const dialog = await import("../web/src/components/editor/adopt-dialog.tsx");

  const body = spyOn(dialog, "AdoptDialog").mockImplementation((props) =>
    createElement(dialog.AdoptDialogBody, props),
  );

  const book = { ...page.book, canvas: { items: [] } };
  const initial = { ...itemWith([page.feedback], book), id: "already-open-apply" };

  const { latest, setBusy, unmount } = await controller(
    { ...page, book },
    initial,
    false,
    true,
    createElement(AdoptDialogHost),
  );

  using change = spyOn(api, "changePlanning").mockResolvedValue({
    planning: book,
    revision: "placed",
  });

  try {
    await act(async () =>
      requestAdopt(
        initial.id,
        {
          key: "door",
          source: "row",
          base: page.key,
          plan: page.plan,
          shots: ["door"],
        },
        async () => ({
          revision: "r1",
          blocked: [],
          shift: 0,
          moved: [],
          touched: [],
          sound: false,
          cuts: [{ shot: "door", number: 1, scene: 1, start: 0, end: 1, seconds: 1 }],
        }),
      ),
    );
    expect(applyButton().hasAttribute("disabled")).toBe(false);
    const confirm = latest().adopt;
    await setBusy(true);
    await act(() => confirm(["door"], "r1"));
    expect({
      disabled: applyButton().hasAttribute("disabled"),
      placed: change.mock.calls.length,
    }).toEqual({ disabled: true, placed: 0 });
  } finally {
    await unmount();
    clearAdopt(initial.id);
    body.mockRestore();
  }
});

test("Apply rechecks the video lock after temporary row placement before sending", async () => {
  const { api } = await import("../web/src/api.ts");
  const book = { ...page.book, canvas: { items: [] } };
  const initial = { ...itemWith([page.feedback], book), id: "apply-during-preview" };
  const { session, latest, unmount } = await controller({ ...page, book }, initial, false, true);

  using change = spyOn(api, "changePlanning").mockImplementation(async (_, input) => {
    if (input.kind !== "canvas" || input.ops[0].op !== "add") throw new Error("Expected a row");
    session.set("previewId", past.id);

    return { planning: { ...book, canvas: { items: [input.ops[0].item] } }, revision: "placed" };
  });

  using post = spyOn(api, "requestEdit").mockResolvedValue(accepted("v1"));

  try {
    const sent = await act(() => latest().adopt(["door"], "r1"));
    expect(change).toHaveBeenCalledTimes(1);
    expect({ sent, posts: post.mock.calls.length }).toEqual({ sent: false, posts: 0 });
  } finally {
    await unmount();
  }
});

test("a docked Apply still queues if an agent starts while the temporary row saves", async () => {
  const { api } = await import("../web/src/api.ts");
  const book = { ...page.book, canvas: { items: [] } };
  const initial = { ...itemWith([page.feedback], book), id: "queue-docked-apply" };
  const { latest, setBusy, unmount } = await controller({ ...page, book }, initial, false);
  const saving = Promise.withResolvers<void>();

  using change = spyOn(api, "changePlanning").mockImplementation(async (_, input) => {
    if (input.kind !== "canvas" || input.ops[0].op !== "add") throw new Error("Expected a row");
    await saving.promise;

    return { planning: { ...book, canvas: { items: [input.ops[0].item] } }, revision: "placed" };
  });

  using post = spyOn(api, "requestEdit").mockResolvedValue(accepted("v1"));

  try {
    let done: Promise<boolean>;
    await act(async () => {
      done = latest().adopt(["door"], "r1");
    });
    expect(change).toHaveBeenCalledTimes(1);
    await setBusy(true);
    saving.resolve();
    expect(await act(() => done)).toBe(true);
    expect(post.mock.calls[0]?.[1].delivery).toBe("queue");
  } finally {
    saving.resolve();
    await unmount();
  }
});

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
    const canvas = useItemCanvas(shown, session.getRun(), noLocks);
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
        onUploaded: noop,
        shown: video,
        files: shown.media,
        draft: undefined,
        waiting: false,
        poster: undefined,
        onPick: noop,
      }),
      createElement(Details, { item: shown }),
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
