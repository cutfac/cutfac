import { expect, test } from "bun:test";

import { Option } from "effect";

import {
  FRAMES,
  filmstrips,
  filmstripStore,
  type Grab,
  type SaveStrip,
} from "../web/src/lib/filmstrip.ts";

interface Call {
  readonly slots: ReadonlyArray<number>;
  readonly onFrame: (slot: number, frame: string) => void;
  readonly wanted: () => boolean;
  readonly finish: () => void;
  readonly fail: () => void;
}

/** A decoder that draws only when the test says, and records what it was asked for. */
function decoder() {
  const calls: Call[] = [];

  const grab: Grab = (_src, slots, onFrame, wanted) =>
    new Promise((resolve, reject) => {
      calls.push({ slots, onFrame, wanted, finish: resolve, fail: () => reject(new Error("bad")) });
    });

  return { calls, grab };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const slotsFrom = (first: number) =>
  Array.from({ length: FRAMES - first }, (_, index) => first + index);

class Video extends EventTarget {
  src = "";
  loads = 0;
  duration = 16;
  videoWidth = 1280;
  videoHeight = 720;
  time = 0;
  set currentTime(time: number) {
    this.time = time;
    queueMicrotask(() => this.dispatchEvent(new Event("seeked")));
  }
  pause() {}
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
  load() {
    this.loads++;
  }
}

function captureElements(stack: DisposableStack) {
  const videos: Video[] = [];
  const before = Object.getOwnPropertyDescriptor(globalThis, "document");
  stack.defer(() => {
    if (before) Object.defineProperty(globalThis, "document", before);
    else Reflect.deleteProperty(globalThis, "document");
  });

  function createElement(kind: string) {
    if (kind === "video") {
      const video = new Video();
      videos.push(video);

      return video;
    }

    let time = -1;

    return {
      getContext: () => ({
        drawImage: (video: Video) => {
          time = video.time;
        },
      }),
      toDataURL: (_type: string, quality: number) => `${time}:${quality}`,
    };
  }

  Object.assign(globalThis, { document: { createElement } });

  return videos;
}

test("parallel decoders save all frames in timeline order with the opening poster", async () => {
  using stack = new DisposableStack();
  const videos = captureElements(stack);
  const saved = Promise.withResolvers<Parameters<SaveStrip>[0]>();
  stack.defer(filmstrips.watch("/parallel.mp4", () => {}, saved.resolve));
  expect(videos).toHaveLength(4);

  videos[1]?.dispatchEvent(new Event("loadedmetadata"));
  await settle();
  expect(filmstrips.frames("/parallel.mp4").every(Option.isSome)).toBeTrue();

  for (const video of videos) video.dispatchEvent(new Event("loadedmetadata"));
  const preview = await saved.promise;
  expect(preview.poster).toBe("0:0.8");
  expect(preview.frames).toEqual(slotsFrom(0).map((slot) => `${slot + 0.5}:0.6`));
});

test("leaving during metadata loading releases every decoder and allows retry", async () => {
  using stack = new DisposableStack();
  const videos = captureElements(stack);
  const src = "/cancel.mp4";
  filmstrips.watch(src, () => {})();
  await settle();
  expect(videos.map((video) => [video.src, video.loads])).toEqual(
    Array.from({ length: 4 }, () => ["", 1]),
  );
  stack.defer(filmstrips.watch(src, () => {}));
  expect(videos.filter((video) => video.src === src)).toHaveLength(4);
});

test("each frame shows on the track as soon as it is drawn", () => {
  const { calls, grab } = decoder();
  const store = filmstripStore(grab);
  let changes = 0;
  store.watch("clip.mp4", () => changes++);

  calls[0]?.onFrame(0, "frame-0");

  expect(changes).toBe(1);
  expect(store.frames("clip.mp4")[0]).toEqual(Option.some("frame-0"));
  expect(store.frames("clip.mp4")[1]).toEqual(Option.none());
});

test("coming back to a video shows the frames already drawn and grabs only the rest", async () => {
  const { calls, grab } = decoder();
  const store = filmstripStore(grab);
  const leave = store.watch("clip.mp4", () => undefined);
  calls[0]?.onFrame(0, "frame-0");
  calls[0]?.onFrame(1, "frame-1");

  leave();

  expect(calls[0]?.wanted()).toBe(false);

  calls[0]?.finish();
  await settle();
  store.watch("clip.mp4", () => undefined);

  expect(store.frames("clip.mp4").slice(0, 2)).toEqual([
    Option.some("frame-0"),
    Option.some("frame-1"),
  ]);
  expect(calls[1]?.slots).toEqual(slotsFrom(2));
});

test("coming back while the frames are still being drawn carries on instead of starting over", () => {
  const { calls, grab } = decoder();
  const store = filmstripStore(grab);
  store.watch("clip.mp4", () => undefined)();
  store.watch("clip.mp4", () => undefined);

  expect(calls).toHaveLength(1);
  expect(calls[0]?.wanted()).toBe(true);
});

test("zooming into a selection fills a separate strip and keeps the full video thumbnails", () => {
  const { calls, grab } = decoder();
  const store = filmstripStore(grab);
  const zoom = { start: 12, end: 15 };
  const leave = store.watch("clip.mp4", () => undefined);
  calls[0]?.onFrame(0, "opening");
  leave();
  const close = store.watch("clip.mp4", () => undefined, undefined, zoom);
  calls[1]?.onFrame(0, "middle");
  close();
  expect(store.frames("clip.mp4", zoom)[0]).toEqual(Option.some("middle"));
  expect(store.frames("clip.mp4")[0]).toEqual(Option.some("opening"));
});

test("a video the browser can't decode isn't decoded again while it stays open", async () => {
  const { calls, grab } = decoder();
  const store = filmstripStore(grab);
  store.watch("broken.mp4", () => undefined);

  calls[0]?.fail();
  await settle();

  expect(calls).toHaveLength(1);
});
