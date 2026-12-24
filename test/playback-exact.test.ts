import { expect, test } from "bun:test";

import type { Shot } from "../src/core/composition.ts";
import type { LiveFilm } from "../web/src/lib/composition-clip.ts";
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

test("a GPU shot selects its own 60 fps picture even after a same-rate native shot probed the file", async () => {
  const streams: Decoder[] = [];

  class Decoder extends EventTarget {
    serial = 0;

    postMessage(request: PlaybackRequest) {
      if (request.type === "open" || request.type === "seek") {
        streams.push(this);
        this.serial = request.serial;
      }
    }

    send(reply: PlaybackReply) {
      this.dispatchEvent(new MessageEvent("message", { data: reply }));
    }

    picture(timestamp: number) {
      // SAFETY: the playback ring only uses timestamp, coded size and ownership.
      const frame = { timestamp, codedWidth: 1080, codedHeight: 1920, close() {} } as VideoFrame;
      this.send({ type: "frame", serial: this.serial, frame });
    }

    terminate() {}
  }

  const previous = Object.getOwnPropertyDescriptors(globalThis);
  const location = { search: "?api=http://cutfac.test", href: "http://cutfac.test/" };
  Object.assign(globalThis, { location, Worker: Decoder, VideoDecoder: {} });

  try {
    const { ExactPlayback } = await import("../web/src/lib/playback-exact.ts");
    const playback = new ExactPlayback();

    try {
      expect(playback.shot(doc, native, 0, fps)).toBeUndefined();
      const probe = streams.at(-1);

      if (!probe) throw new Error("Missing rate probe");
      probe.send({ type: "opened", serial: 0, result: "ok" });
      probe.send({ type: "rate", serial: 0, fps: 60 });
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
      decoder.send({ type: "failed", serial: decoder.serial });
      expect(playback.shot(doc, gpu, 122, fps)).toBeUndefined();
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
});
