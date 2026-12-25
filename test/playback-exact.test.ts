import { expect, test } from "bun:test";

import type { Shot } from "../src/core/composition.ts";
import type { LiveFilm } from "../web/src/lib/composition-clip.ts";
import type { ExactPlayback } from "../web/src/lib/playback-exact.ts";
import type { PlaybackReply, PlaybackRequest } from "../web/src/lib/playback-protocol.ts";

const fps = { num: 60, den: 1 };

const native: Shot = {
  from: 0,
  until: 180,
  scene: {
    id: "plain",
    frames: 180,
    video: { src: "footage.mp4" },
    background: "#000000",
    layers: [],
  },
};

const gpu: Shot = {
  from: 180,
  until: 360,
  scene: { ...native.scene, id: "graded", grade: { saturation: 0 } },
};

const doc: LiveFilm = {
  id: "playback",
  dir: "playback",
  revision: "one",
  assets: { "footage.mp4": "1" },
  changes: [],
  published: false,
  film: {
    version: 1,
    width: 1080,
    height: 1920,
    output: "out.mp4",
    fps,
    scenes: [native.scene, gpu.scene],
  },
};

function fakeWorkers() {
  const streams: Decoder[] = [];

  class Decoder extends EventTarget {
    open: Extract<PlaybackRequest, { type: "open" }> | undefined;
    seek: Extract<PlaybackRequest, { type: "seek" }> | undefined;

    postMessage(request: PlaybackRequest) {
      if (request.type === "open") {
        streams.push(this);
        this.open = request;
        this.seek = undefined;
      } else if (request.type === "seek") this.seek = request;
    }

    send(reply: PlaybackReply) {
      this.dispatchEvent(new MessageEvent("message", { data: reply }));
    }

    picture(timestamp: number) {
      // SAFETY: the playback ring only uses timestamp, coded size and ownership.
      const frame = { timestamp, codedWidth: 1080, codedHeight: 1920, close() {} } as VideoFrame;

      if (!this.seek) throw new Error("Missing seek request");
      this.send({ type: "frame", serial: this.seek.serial, frame });
    }

    terminate() {}
  }

  return { Decoder, streams };
}

async function withPlayback(
  run: (playback: ExactPlayback, streams: ReturnType<typeof fakeWorkers>["streams"]) => void,
) {
  const { Decoder, streams } = fakeWorkers();
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  const location = { search: "?api=http://cutfac.test", href: "http://cutfac.test/" };
  Object.assign(globalThis, { location, Worker: Decoder, VideoDecoder: {} });

  try {
    const { ExactPlayback } = await import("../web/src/lib/playback-exact.ts");
    const playback = new ExactPlayback();

    try {
      run(playback, streams);
    } finally {
      playback.dispose();
    }
  } finally {
    for (const key of ["location", "Worker", "VideoDecoder"] as const) {
      const descriptor = previous[key];

      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test("a GPU shot selects its own 60 fps picture even after a same-rate native shot probed the file", () =>
  withPlayback((playback, streams) => {
    expect(playback.shot(doc, native, 0, fps)).toBeUndefined();
    const probe = streams.at(-1);

    if (!probe?.open) throw new Error("Missing rate probe");
    probe.send({ type: "opened", serial: probe.open.serial, result: "ok" });
    probe.send({ type: "rate", serial: probe.open.serial, fps: 60 });
    expect(playback.shot(doc, native, 1, fps)).toBeUndefined();
    const shot = playback.shot(doc, gpu, 120, fps);
    playback.sync(shot, undefined);
    const decoder = streams.at(-1)!;
    decoder.picture(1_983_333);
    expect(playback.sync(shot, undefined).frame).toBeUndefined();
    decoder.picture(2_000_000);
    decoder.picture(2_016_667);
    expect(playback.sync(shot, undefined).frame?.timestamp).toBe(2_000_000);
    expect(playback.sync(playback.shot(doc, gpu, 121, fps), undefined).frame?.timestamp).toBe(
      2_016_667,
    );
    decoder.send({ type: "failed", serial: decoder.seek!.serial });
    expect(playback.shot(doc, gpu, 122, fps)).toBeUndefined();
  }));

function clip(id: string, src: string): Shot {
  return { ...gpu, scene: { ...gpu.scene, id, video: { src } } };
}

test.each(["mov", "webm"])(
  "1× GPU playback opens .%s and falls back only for the unsupported URL",
  (ext) =>
    withPlayback((playback, streams) => {
      const src = `footage.${ext}`;
      const other = `other.${ext}`;
      const film = { ...doc, assets: { [src]: "1", [other]: "1" } };
      const shot = playback.shot(film, clip("graded", src), 0, fps);
      playback.sync(shot, undefined);
      const rejected = streams.at(-1);

      if (!rejected?.open) throw new Error(`Missing WebCodecs open request for ${src}`);
      expect(rejected.open.url).toContain(src);
      expect(rejected.seek).toBeDefined();
      rejected.send({ type: "opened", serial: rejected.open.serial, result: "unsupported" });
      expect(playback.shot(film, clip("another-cut", src), 1, fps)).toBeUndefined();

      const next = playback.shot(film, clip("independent", other), 0, fps);
      playback.sync(next, undefined);
      const decoder = streams.at(-1);

      if (!decoder?.open) throw new Error("Missing independent open request");
      expect(decoder.open.url).toContain(other);
      decoder.send({ type: "opened", serial: decoder.open.serial, result: "ok" });
      decoder.send({ type: "rate", serial: decoder.open.serial, fps: 60 });
      decoder.picture(0);
      expect(playback.sync(next, undefined).frame?.timestamp).toBe(0);
    }),
);
