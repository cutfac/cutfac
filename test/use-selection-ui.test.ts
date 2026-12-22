import { expect, mock, test } from "bun:test";

import { act, createElement, useLayoutEffect } from "react";

import type { Media } from "../web/src/api.ts";
import { itemWith, request } from "./boardRequests.ts";
import { board, installFakeWindow } from "./canvasWindowDom.ts";
import { live } from "./canvasWindowFilmRow.ts";

installFakeWindow();

const raw = { kind: "video", name: "raw.mp4", size: 1, mtime: 1 } as const;

const other = { ...raw, name: "other.mp4" };

const restored = { ...raw, size: 5, mtime: 10 };

const feedback = request("edit", 1, { media: raw.name, timecode: 3 });

async function editor() {
  const { useSelection } = await import("../web/src/components/editor/use-selection.ts");
  const { mediaUrl } = await import("../web/src/components/editor/item-media.tsx");
  const { playbackUrl } = await import("../web/src/api/client.ts");
  const { itemStore } = await import("../web/src/lib/item-store.ts");
  const item = itemWith([feedback], { id: `raw-${crypto.randomUUID()}`, media: [raw, other] });
  const store = itemStore(item.id, item);
  const { session, render, unmount } = await board(item);
  session.set("media", raw.name);
  const { player } = session;
  let selection: ReturnType<typeof useSelection>;

  function Editor() {
    const current = useSelection(player, item.media, raw, undefined, () => false);
    useLayoutEffect(() => {
      selection = current;
    });

    return null;
  }

  await render(createElement(Editor));
  const { applied, pick } = selection!;
  await store.accept(store.ticket(), { ...item, media: [restored, other] }, ["files"]);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "HTMLMediaElement");
  Object.assign(globalThis, { HTMLMediaElement: { HAVE_METADATA: 1 } });
  const src = (file: Media) => playbackUrl(mediaUrl(item, file));

  const video = Object.assign(new EventTarget(), {
    currentTime: 0,
    duration: 10,
    paused: true,
    muted: false,
    readyState: 2,
    HAVE_CURRENT_DATA: 2,
    currentSrc: src(raw),
    getAttribute: (): string => video.currentSrc,
    play: mock(() => Promise.resolve()),
    pause() {},
  });

  const element: EventTarget = video;
  // SAFETY: The event target supplies the media properties used by Player.
  const attach = () => player.attach(element as HTMLVideoElement);
  let detach = attach();

  return {
    session,
    video,
    apply: (entry = feedback) => act(() => applied(entry)),
    pickOther: () => act(() => pick(other.name)),
    showComposition() {
      detach?.();
      detach = player.attachComposition(() => undefined);
      player.updateComposition(10, 16 / 9, 1 / 30);
    },
    remountVideo() {
      detach?.();
      detach = attach();
    },
    load(file: Media) {
      video.currentSrc = src(file);
      video.currentTime = 0;
      video.readyState = 0;
      video.dispatchEvent(new Event("emptied"));
      video.readyState = 1;
      video.dispatchEvent(new Event("loadedmetadata"));
      video.readyState = 2;
      video.dispatchEvent(new Event("loadeddata"));
    },
    async [Symbol.asyncDispose]() {
      detach?.();

      if (previous) Object.defineProperty(globalThis, "HTMLMediaElement", previous);
      else Reflect.deleteProperty(globalThis, "HTMLMediaElement");
      await unmount();
    },
  };
}

test("a delayed restore callback plays already-loaded footage now, not the next file", async () => {
  await using view = await editor();
  view.load(restored);
  await view.apply();
  expect(view.video.currentTime).toBeCloseTo(3, 4);
  expect(view.video.play).toHaveBeenCalledTimes(1);
  view.load(other);
  expect(view.video.currentTime).toBe(0);
  expect(view.video.play).toHaveBeenCalledTimes(1);
});

test("a pending restore follows the latest file stamp past unrelated metadata", async () => {
  await using view = await editor();
  await act(() => view.session.set("media", other.name));
  await view.apply();
  expect(view.video.play).not.toHaveBeenCalled();
  view.load(other);
  expect(view.video.currentTime).toBe(0);
  expect(view.video.play).not.toHaveBeenCalled();
  expect(view.session.get("media")).toBe(raw.name);
  view.load(restored);
  expect(view.video.currentTime).toBeCloseTo(3, 4);
  expect(view.video.play).toHaveBeenCalledTimes(1);
});

test("picking another file cancels a pending restore, even when returning to the restored src", async () => {
  await using view = await editor();
  await view.apply();
  await view.pickOther();
  view.load(restored);
  expect(view.video.currentTime).toBe(0);
  expect(view.video.play).not.toHaveBeenCalled();
});

test("a composition cannot consume playback queued for restored raw footage", async () => {
  await using view = await editor();
  await view.apply();
  view.showComposition();
  expect(view.session.player.getState()).toMatchObject({ time: 0, paused: true });
  view.remountVideo();
  view.load(restored);
  expect(view.video.currentTime).toBeCloseTo(3, 4);
  expect(view.video.play).toHaveBeenCalledTimes(1);
});

for (const scenario of ["unpublished", "published", "switching"]) {
  test(`a first cut plays on the composition canvas without cueing footage (${scenario})`, async () => {
    await using view = await editor();
    const { session } = view;
    const published = scenario === "published";
    const output = published ? restored.name : live.film.output;
    const firstCut = request("first", 2, { media: output, timecode: 0.4, end: 0.8 });
    await act(() => {
      session.rememberComposition({ ...live, published, film: { ...live.film, output } });

      if (scenario !== "switching") session.set("media", output);
    });

    if (scenario !== "switching") view.showComposition();
    await view.apply(firstCut);

    if (scenario === "switching") view.showComposition();
    expect(session.get("media")).toBe(output);
    expect(session.player.getState().paused).toBe(false);
    expect(session.player.getState().time).toBeGreaterThanOrEqual(0.4);
    expect(session.player.loop).toBeUndefined();
    expect(session.get("target")).toEqual({});
    view.remountVideo();
    view.load(restored);
    expect(view.video.play).not.toHaveBeenCalled();
  });
}

test("remounting another video resumes its position without taking the restored file's playback", async () => {
  await using view = await editor();
  await act(() => view.session.set("media", other.name));
  view.load(other);
  view.session.player.seek(6);
  await view.apply();
  view.remountVideo();
  view.load(other);
  expect(view.video.currentTime).toBeCloseTo(6, 4);
  expect(view.video.play).not.toHaveBeenCalled();
  view.load(restored);
  expect(view.video.currentTime).toBeCloseTo(3, 4);
  expect(view.video.play).toHaveBeenCalledTimes(1);
});
