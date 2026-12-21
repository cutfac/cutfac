import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";

import { Option } from "effect";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { toast } from "sonner";

import { sceneId } from "../src/core/sceneSchema.ts";
import type { ItemPointer, MediaVersion } from "../web/src/api.ts";
import { requestFingerprint } from "../web/src/components/editor/canvas-data.ts";
import { en } from "../web/src/i18n/en.tsx";
import { EditorContext } from "../web/src/lib/editor-context.ts";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import { LiveState } from "../web/src/lib/live.ts";
import { frameUrl, holdFrame, releaseFrame, watchFrames } from "../web/src/lib/pointer-frames.ts";
import type { Target } from "../web/src/lib/target.ts";
import { request } from "./boardRequests.ts";
import { plan, scene, video } from "./cutFixtures.ts";
import {
  composerNode,
  nativeDrag,
  restoreEditorDragHost,
  setupEditorDragHost,
} from "./editorDragSupport.ts";
import { episode } from "./editorTabsSupport.ts";
import { Host, mime, mount, noop, pointer, transfer } from "./itemPointerDragSupport.ts";
import { renderEnglish } from "./renderEnglish.ts";

beforeAll(setupEditorDragHost);

afterAll(restoreEditorDragHost);

const film = video([scene("a"), scene("b")]);

const production = request("production", 1, {
  media: film.output,
  creative: { kind: "produce", plan: plan("a", "b") },
});

const source = episode("source");

const item = { ...source, doc: { ...source.doc, feedback: [production] } };

const live = {
  film,
  id: item.id,
  dir: item.dir,
  revision: "live",
  assets: {},
  changes: [],
  published: false,
};

const shot = { production: production.id, shot: "a", number: 1 };

const cut = { ...pointer, part: { key: "cut", revision: "live", timecode: 0, end: 1, shot } };

const version = { ...pointer, part: { key: "version", revision: "old" } };

async function editor() {
  const { ItemPointerProvider } = await import("../web/src/components/item-pointer-provider.tsx");
  const hooks = await import("../web/src/hooks.ts");
  const load = spyOn(hooks, "useLive");
  load.mockReturnValue({
    state: LiveState.Loading(),
    data: undefined,
    reload: noop,
    setData: noop,
  });
  const session = new EditorSession();
  session.rememberItem(item);
  const board = await mount();
  const { host } = board;

  return {
    host,
    session,
    show(node: ReactNode) {
      const scope = { children: createElement(EditorContext, { value: session }, node) };

      return board.show(createElement(ItemPointerProvider, scope));
    },
    async drag(button: Host) {
      expect(button.getAttribute("draggable")).toBe("true");
      const data = transfer();
      await host.fire("dragstart", button, data);
      const payload: { pointer: ItemPointer } = JSON.parse(data.getData(mime));

      return { data, pointer: payload.pointer, cancel: () => host.fire("dragend", button, data) };
    },
    async [Symbol.asyncDispose]() {
      load.mockRestore();
      await board[Symbol.asyncDispose]();
    },
  };
}

async function strip() {
  const { StoryStrip } = await import("../web/src/components/editor/story-strip.tsx");
  const buttons = await import("../web/src/components/editor/film-row-button.tsx");
  const row = spyOn(buttons, "FilmRowButton").mockImplementation(() => createElement("span"));
  const view = await editor();
  let target: Target = {};
  const tile = (n: number) => view.host.querySelector(`[aria-label="${n}"]`)!;

  function show(props: Partial<ComponentProps<typeof StoryStrip>> = {}) {
    return view.show(
      createElement(StoryStrip, {
        item,
        live,
        filmError: undefined,
        player: view.session.player,
        target,
        retarget: (next) => {
          target = next;
        },
        onCompare: noop,
        setItem: noop,
        editing: false,
        merging: false,
        previewing: false,
        ...props,
      }),
    );
  }

  return {
    ...view,
    replace: view.show,
    tile,
    show,
    selected: () => target,
    async click(n: number, shiftKey = false) {
      const event = Object.assign(new Event("click", { bubbles: true }), { shiftKey });
      await view.host.dispatch(event, tile(n));
      await show();

      return target;
    },
    async [Symbol.asyncDispose]() {
      row.mockRestore();
      await view[Symbol.asyncDispose]();
    },
  };
}

test("a tile drags its saved cut without selecting it, taking a frame only inside its span", async () => {
  await using view = await strip();
  const capture = await import("../web/src/lib/frame-capture.ts");
  using frames = spyOn(capture, "captureFrame").mockResolvedValue(Option.some(new Blob(["frame"])));
  await view.show();
  const selected = await view.click(2);
  expect(selected).toMatchObject({ start: 1, end: 2, cut: { shot: "b", number: 2 } });
  const away = await view.drag(view.tile(2));
  expect(away.pointer.part).toMatchObject({ timecode: 1, end: 2, shot: { shot: "b" } });
  expect(frames).not.toHaveBeenCalled();
  await away.cancel();
  const here = await view.drag(view.tile(1));
  expect(view.selected()).toEqual(selected);
  expect(here.pointer).toEqual({
    kind: "item",
    item: { id: item.id, created: item.doc.created },
    part: { key: expect.any(String), revision: "live", timecode: 0, end: 1, shot },
  });
  const key = here.pointer.part!.key;
  expect(Option.isSome(frameUrl(key))).toBe(true);
  await here.cancel();
  expect(Option.isNone(frameUrl(key))).toBe(true);
});

test("a detached tile releases cancelled frames but never takes back a frame dropped into chat", async () => {
  await using view = await strip();
  const capture = await import("../web/src/lib/frame-capture.ts");

  using frames = spyOn(capture, "captureFrame");
  frames.mockResolvedValue(Option.some(new Blob(["frame"])));

  const fire = nativeDrag(view.host);

  for (const finish of ["dragend", "drop", "chat"]) {
    await view.show();
    const drag = await view.drag(view.tile(1));
    const key = drag.pointer.part!.key;
    expect(Option.isSome(frameUrl(key))).toBe(true);
    await view.replace(await composerNode({ item: episode("destination"), target: {} }));
    const zone = view.host.querySelector('[data-slot="dropzone"]')!;

    if (finish === "chat") {
      await fire("dragover", zone, drag.data);
      await fire("drop", zone, drag.data);
      expect(view.session.get("pointers").map((entry) => entry.pointer)).toEqual([drag.pointer]);
      await view.show();
      await (await view.drag(view.tile(2))).cancel();
      expect(Option.isSome(frameUrl(key))).toBe(true);
      releaseFrame(key);
    } else {
      await fire(finish, view.host, drag.data);
      expect(Option.isNone(frameUrl(key))).toBe(true);
    }
  }
});

test("dragging a later piece of a split cut names just that piece", async () => {
  await using view = await strip();

  const split = video([
    scene("a"),
    scene("b"),
    scene("again", 30, { id: "a", from: 30, until: 60 }),
  ]);

  await view.show({ live: { ...live, film: split } });
  const label = `${en.strip.changedCut(1)} · ${en.strip.piece({ index: 2, count: 2 })}`;
  const drag = await view.drag(view.host.querySelector(`[aria-label="${label}"]`)!);
  expect(drag.pointer.part).toEqual({
    key: expect.any(String),
    revision: "live",
    timecode: 2,
    end: 3,
    shot: { ...shot, piece: { index: 2, count: 2 } },
  });
  await drag.cancel();
});

test("dragging the second tile after Shift-click takes both cuts in film order", async () => {
  await using view = await strip();
  await view.show();
  await view.click(1);
  await view.click(2, true);
  const drag = await view.drag(view.tile(2));
  expect(drag.pointer.part).toEqual({
    key: expect.any(String),
    revision: "live",
    timecode: 0,
    end: 2,
    shot: { ...shot, rest: [{ shot: "b", number: 2 }] },
  });
  await drag.cancel();
});

test("a saved tile stops dragging during edits, variants, previews and on a scene item", async () => {
  await using view = await strip();
  const options = request("options", 2, { media: film.output, variants: { wanted: 2, saved: [] } });
  await view.show();
  expect(view.tile(1).getAttribute("draggable")).toBe("true");

  for (const props of [
    { live: { ...live, revision: "" } },
    { live: { ...live, editing: true } },
    { editing: true },
    { previewing: true },
    { merging: true },
    { filmError: "Unavailable" },
    { item: { ...item, doc: { ...item.doc, feedback: [production, options] } } },
    { item: { ...item, id: sceneId(item.id, "abcd1234", 1) } },
  ]) {
    await view.show(props);
    expect(view.tile(1).getAttribute("draggable")).not.toBe("true");
  }
});

test("history clicks preview, but only a saved non-scene version drags its revision", async () => {
  const { VersionHistory } = await import("../web/src/components/editor/history.tsx");
  await using view = await editor();

  const mp4: MediaVersion = {
    id: "file",
    at: production.at,
    file: "old.mp4",
    media: film.output,
    size: 1,
  };

  const saved = { ...mp4, id: "edit", file: "old.json", revision: "old" };
  const history = { ...item.history, versions: [mp4, saved] };
  const onPreview = mock(noop);

  const show = (id: string) =>
    view.show(
      createElement(VersionHistory, {
        item: { ...item, id, history },
        running: false,
        previewing: undefined,
        onPreview,
        onClose: noop,
        grip: null,
      }),
    );

  await show(item.id);
  const rows = () => view.host.querySelectorAll("[aria-pressed]");
  const row = rows()[0]!;
  await view.host.dispatch(new Event("click", { bubbles: true }), row);
  expect(onPreview).toHaveBeenCalledWith(saved);
  const drag = await view.drag(row);
  expect(drag.pointer).toEqual({
    kind: "item",
    item: { id: item.id, created: item.doc.created },
    part: { key: expect.any(String), revision: "old" },
  });
  expect(rows()[1]!.getAttribute("draggable")).not.toBe("true");
  await show(sceneId(item.id, "abcd1234", 1));
  expect(rows()[0]!.getAttribute("draggable")).not.toBe("true");
});

test("the grip drags a cut without nested times and preserves a box instead when both are selected", async () => {
  await using view = await editor();
  const range = { start: 0, end: 1 };
  const region = { at: 0, x: 0.1, y: 0.2, w: 0.3, h: 0.4 };

  for (const extra of [{}, { region }]) {
    await view.show(
      await composerNode({
        item,
        revision: "live",
        selectionFilm: { output: film.output, editing: false, planning: false, preview: false },
        target: { ...range, cut: { ...range, ...shot }, ...extra },
      }),
    );
    const drag = await view.drag(view.host.querySelector(`[aria-label="${en.pointers.grip}"]`)!);
    expect(drag.pointer.part).toEqual({
      key: expect.any(String),
      revision: "live",
      timecode: 0,
      end: 1,
      ...("region" in extra ? { region } : { shot }),
    });
    await drag.cancel();
  }
});

test("chips distinguish a named cut from a whole saved version", async () => {
  const { PointerChips } = await import("../web/src/components/editor/pointer-chips.tsx");
  const html = renderEnglish(createElement(PointerChips, { pointers: [cut, version] }));
  expect(html).toContain("intro · Cut 1 · 0:00.0–0:01.0");
  expect(html).toContain("intro · saved version");
});

test("draft hover describes a whole version, a captured cut and a frameless piece separately", async () => {
  const { PointerChips } = await import("../web/src/components/editor/pointer-chips.tsx");
  const tooltip = await import("../web/src/components/ui/tooltip.tsx");

  using popup = spyOn(tooltip, "TooltipContent");
  popup.mockImplementation(({ children }) => createElement("aside", null, children));

  const piece = {
    ...pointer,
    part: { ...cut.part, key: "piece", shot: { ...shot, piece: { index: 2, count: 3 } } },
  };

  const render = (entry: ItemPointer) =>
    renderEnglish(createElement(PointerChips, { pointers: [entry], onRemove: noop }));

  const ready = Promise.withResolvers<void>();
  const stop = watchFrames(ready.resolve);
  holdFrame(cut.part.key, Promise.resolve(Option.some(new Blob(["frame"]))));

  try {
    await ready.promise;
    expect(render(version)).toContain(en.pointers.hoverVersion);
    expect(render(cut)).toContain(en.pointers.hover);
    const html = render(piece);
    expect(html).toContain("intro · Cut 1 · piece 2/3 · 0:00.0–0:01.0");
    expect(html).toContain("Keeps the scenes as sent with this request");
    expect(html).not.toContain(en.pointers.hover);
  } finally {
    stop();
    releaseFrame(cut.part.key);
  }
});

test("a self-drop points to history for a version and to the current selection for a cut", async () => {
  const { attachAndOpen } = await import("../web/src/components/item-pointer-provider.tsx");
  const before = toast.getHistory().length;
  expect(attachAndOpen(pointer.item.id, version)).toBe(false);
  expect(attachAndOpen(pointer.item.id, cut)).toBe(false);
  expect(toast.getHistory().slice(before)).toMatchObject([
    { title: "You can open this video's versions in its history" },
    { title: en.pointers.selfSelection },
  ]);
});

const fingerprint = (ref: typeof shot) =>
  requestFingerprint("other", {
    body: "Match this",
    agent: "queue",
    pointers: [{ ...cut, part: { ...cut.part, shot: ref } }],
  });

test("changing only the storyboard shot changes the request fingerprint", () => {
  expect(fingerprint(shot)).not.toBe(fingerprint({ ...shot, shot: "b" }));
  expect(fingerprint(shot)).toBe(fingerprint({ number: 1, shot: "a", production: production.id }));
});
