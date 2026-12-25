import { expect, jest, test } from "bun:test";

import type { Shot } from "../src/core/composition.ts";
import type { LiveFilm } from "../web/src/lib/composition-clip.ts";
import { FrameSeeker, type SeekRequest, type SeekResult } from "../web/src/lib/frame-seeker.ts";
import { ExactFrameRing } from "../web/src/lib/playback-frames.ts";
import { NativePlayback } from "../web/src/lib/playback-native.ts";
import type { PlaybackReply, PlaybackRequest } from "../web/src/lib/playback-protocol.ts";

const fps = { num: 30, den: 1 };

function clip(id: string, graded = true): Shot {
  return {
    from: 0,
    until: 90,
    scene: {
      id,
      frames: 90,
      video: { src: `${id}.mp4` },
      ...(graded && { grade: { saturation: 0 } }),
      background: "#000000",
      layers: [],
    },
  };
}

const plain = clip("plain", false);

const active = clip("active");

const next = clip("next");

const doc: LiveFilm = {
  id: "film",
  dir: "film",
  revision: "one",
  assets: { "plain.mp4": "1", "active.mp4": "1", "next.mp4": "1" },
  changes: [],
  published: false,
  film: {
    version: 1,
    width: 1080,
    height: 1920,
    output: "out.mp4",
    fps,
    scenes: [plain.scene, active.scene, next.scene],
  },
};

function picture(timestamp: number, close = () => {}) {
  // SAFETY: No pixel access in the controller; frames only carry a PTS, size and ownership.
  return { timestamp, codedWidth: 3840, codedHeight: 2160, close } as VideoFrame;
}

function saveBrowser(...names: string[]) {
  const saved = names.map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );

  return () => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}

function workers() {
  const live = new Set<Decoder>();
  let peak = 0;

  class Decoder extends EventTarget {
    url = "";
    serial = 0;
    seek = 0;

    constructor() {
      super();
      live.add(this);
      peak = Math.max(peak, live.size);
    }

    postMessage(request: PlaybackRequest | SeekRequest) {
      if (request.type === "open") {
        this.url = request.url;

        if ("serial" in request) this.serial = request.serial;
      } else if (request.type === "seek") this.seek = request.serial;
    }

    send(data: PlaybackReply | SeekResult) {
      this.dispatchEvent(new MessageEvent("message", { data }));
    }

    terminate() {
      live.delete(this);
    }
  }

  return {
    Decoder,
    live,
    get peak() {
      return peak;
    },
    get(id: string, extension = "mp4") {
      const worker = [...live].find((item) => item.url.includes(`/${id}.${extension}`));

      if (!worker) throw new Error(`No decoder for ${id}`);

      return worker;
    },
  };
}

async function withWorkers(
  run: (
    pool: ReturnType<typeof workers>,
    Playback: typeof import("../web/src/lib/playback-exact.ts").ExactPlayback,
    sharedPicture: typeof import("../web/src/lib/playback-exact.ts").sharedPicture,
  ) => void | Promise<void>,
) {
  const pool = workers();
  const restore = saveBrowser("location", "Worker", "VideoDecoder");
  const location = { search: "?api=http://cutfac.test", href: "http://cutfac.test/" };
  Object.assign(globalThis, { location, Worker: pool.Decoder, VideoDecoder: {} });

  try {
    const { ExactPlayback, sharedPicture } = await import("../web/src/lib/playback-exact.ts");
    await run(pool, ExactPlayback, sharedPicture);
  } finally {
    restore();
  }
}

test("two playback slots preempt probes then standby, and busy sources recover on pause", () =>
  withWorkers((pool, Playback, sharedPicture) => {
    const probe = new Playback();
    const editor = new Playback();
    const other = new Playback();
    const waiting = new Playback();

    try {
      editor.reset();
      other.retry();
      waiting.idle();
      expect(pool.peak).toBe(0);
      probe.shot(doc, plain, 0, fps);
      const first = pool.get("plain");
      editor.sync(editor.shot(doc, active, 0, fps), editor.shot(doc, next, 0, fps, 1));
      expect(pool.live.has(first)).toBeFalse();
      const main = pool.get("active");
      const standby = pool.get("next");
      standby.send({ type: "frame", serial: standby.seek, frame: picture(0) });
      expect(sharedPicture(standby.url, 0)).toBeUndefined();
      other.sync(other.shot(doc, next, 0, fps), undefined);
      expect(pool.live.has(standby)).toBeFalse();
      expect(pool.live.has(main)).toBeTrue();
      expect(waiting.shot(doc, active, 0, fps)).toBeUndefined();
      other.idle();
      expect(waiting.shot(doc, active, 0, fps)).toBeDefined();
      expect(pool.peak).toBe(2);
      editor.idle();
      const resumed = editor.shot(doc, active, 0, fps);
      let closed = false;
      main.send({
        type: "frame",
        serial: main.seek,
        frame: picture(0, () => {
          closed = true;
        }),
      });
      expect(closed).toBeTrue();
      expect(editor.sync(resumed, undefined).frame).toBeUndefined();
      waiting.idle();
      probe.shot(doc, plain, 0, fps);
      expect(pool.get("plain")).not.toBe(first);
    } finally {
      for (const item of [probe, editor, other, waiting]) item.dispose();
    }

    expect(pool.live.size).toBe(0);
  }));

test("a native picture at the same PTS cannot verify a replacement source", () => {
  const restore = saveBrowser("VideoFrame", "HTMLMediaElement");
  const native = new NativePlayback();

  class Capture {
    readonly timestamp = 0;
    readonly duration = 33_333;
    readonly codedWidth = 1080;
    readonly codedHeight = 1920;
    close() {}
  }

  const media = { HAVE_CURRENT_DATA: 2 };
  Object.assign(globalThis, { VideoFrame: Capture, HTMLMediaElement: media });

  // SAFETY: NativePlayback only reads the stubbed media state and passes this to Capture.
  const element = {
    currentSrc: "plain.mp4?v=1",
    videoWidth: 1080,
    videoHeight: 1920,
    paused: false,
    seeking: false,
    readyState: 2,
  } as HTMLVideoElement;

  try {
    native.bind(plain, element, fps);
    native.hold(0, 0);
    expect(native.at(0)).toBeDefined();
    Object.assign(element, { currentSrc: "plain.mp4?v=2" });
    native.bind(plain, element, fps);
    expect(native.at(0)).toBeUndefined();
  } finally {
    native.clear();
    restore();
  }
});

test("an audible comparison lends only proven frames and yields to the main playhead", () =>
  withWorkers((pool, Playback, sharedPicture) => {
    const compare = new Playback("comparison");
    const editor = new Playback();
    const other = new Playback();

    try {
      compare.shot(doc, plain, 0, fps);
      expect(pool.live.size).toBe(0);
      compare.sync(compare.shot(doc, next, 0, fps), compare.shot(doc, active, 0, fps, 1));
      expect(pool.live.size).toBe(1);
      const pane = pool.get("next");
      const url = "/files/film/next.mp4?v=1";
      let closed = false;

      const first = picture(0, () => {
        closed = true;
      });

      pane.send({ type: "frame", serial: pane.seek, frame: first });
      expect(sharedPicture(url, 0.02)).toBeUndefined();
      pane.send({ type: "frame", serial: pane.seek, frame: picture(33_333) });
      expect(sharedPicture(url, 0.02)).toBe(first);
      expect(sharedPicture(url, 1 / 30)?.timestamp).toBe(33_333);
      expect(sharedPicture(url, 0)).toBe(first);
      expect(sharedPicture(`${url}2`, 0)).toBeUndefined();
      expect(closed).toBeFalse();
      editor.sync(editor.shot(doc, active, 0, fps), undefined);
      other.sync(other.shot(doc, active, 0, fps), undefined);
      expect(pool.live.has(pane)).toBeFalse();
      expect(sharedPicture(url, 0)).toBeUndefined();
      expect(closed).toBeTrue();
      expect(compare.shot(doc, next, 1, fps)).toBeUndefined();
      expect(pool.peak).toBe(2);
    } finally {
      for (const item of [compare, editor, other]) item.dispose();
    }
  }));

test.each(["mov", "webm"])(
  "plain 1× .%s uses packet PTS even when the VFR source reports the film rate",
  (extension) =>
    withWorkers((pool, Playback) => {
      const editor = new Playback();
      const src = `plain.${extension}`;
      const film = { ...doc, assets: { [src]: "1" } };
      const cut = { ...plain, scene: { ...plain.scene, video: { src, offset: 6 } } };

      try {
        const start = editor.shot(film, cut, 3, fps);
        expect(start).toBeDefined();
        editor.sync(start, undefined);
        const decoder = pool.get("plain", extension);
        decoder.send({ type: "opened", serial: decoder.serial, result: "ok" });
        decoder.send({ type: "rate", serial: decoder.serial, fps: 30 });
        const target = editor.shot(film, cut, 3, fps);
        expect(target).toBeDefined();

        const send = (time: number) =>
          decoder.send({ type: "frame", serial: decoder.seek, frame: picture(time) });

        send(277_000);
        expect(editor.sync(target, undefined).frame).toBeUndefined();
        send(290_000);
        send(305_000);
        expect(editor.sync(target, undefined).frame?.timestamp).toBe(290_000);
      } finally {
        editor.dispose();
      }
    }),
);

test("a silent decoder cannot indefinitely block native playback", () =>
  withWorkers((pool, Playback) => {
    jest.useFakeTimers();
    const editor = new Playback();

    try {
      const target = editor.shot(doc, active, 0, fps);
      editor.sync(target, undefined);
      expect(pool.live.size).toBe(1);
      jest.advanceTimersByTime(5000);
      expect(editor.shot(doc, active, 1, fps)).toBeUndefined();
      expect(pool.live.size).toBe(0);
      editor.retry();
      expect(editor.shot(doc, active, 1, fps)).toBeDefined();
    } finally {
      editor.dispose();
      jest.useRealTimers();
    }
  }));

test.each(["waiting", "failed", "unsupported"])(
  "a %s standby does not spend the primary deadline before a seven-second cut",
  (state) =>
    withWorkers((pool, Playback) => {
      jest.useFakeTimers();
      const editor = new Playback();

      const cut = {
        ...next,
        scene: { ...next.scene, video: { src: "next.mp4", offset: 6, speed: 1.25 } },
      };

      try {
        const current = editor.shot(doc, active, 0, fps);
        const ahead = editor.shot(doc, cut, 0, fps, 1);
        const main = pool.get("active");
        const warm = pool.get("next");
        main.send({ type: "frame", serial: main.seek, frame: picture(0) });
        editor.sync(current, ahead);
        warm.send({
          type: "opened",
          serial: warm.serial,
          result: state === "unsupported" ? "unsupported" : "ok",
        });

        if (state === "failed") warm.send({ type: "failed", serial: warm.seek });
        jest.advanceTimersByTime(7000);

        if (state === "unsupported") {
          editor.retry();
          expect(editor.shot(doc, cut, 0, fps)).toBeUndefined();
          expect(pool.live.size).toBe(0);

          return;
        }

        if (state === "failed") expect(editor.shot(doc, cut, 0, fps, 1)).toBeUndefined();
        const promoted = editor.shot(doc, cut, 0, fps);
        expect(promoted).toBeDefined();
        editor.sync(promoted, undefined);
        const decoder = pool.get("next");
        expect(decoder === warm).toBe(state === "waiting");
        decoder.send({ type: "frame", serial: decoder.seek, frame: picture(200_000) });
        expect(editor.sync(promoted, undefined).frame?.timestamp).toBe(200_000);
      } finally {
        editor.dispose();
        jest.useRealTimers();
      }
    }),
);

test("only the latest visible scrub may take the worker; stale results cannot cancel it", () =>
  withWorkers(async (pool) => {
    let displaced = 0;
    let delivered = 0;
    let closed = 0;

    const frame = () =>
      picture(0, () => {
        closed++;
      });

    const a = new FrameSeeker(() => {
      displaced++;
      a.seek(1);
    });

    const b = new FrameSeeker(() => {
      delivered++;
    });

    try {
      a.warm("/active.mp4");
      b.warm("/next.mp4");
      expect(a.seek(1)).toBe("pending");
      const first = pool.get("active");
      b.prefetch(0);
      expect(pool.peak).toBe(1);
      expect(b.seek(1)).toBe("pending");
      const latest = pool.get("next");
      await Promise.resolve();
      expect(displaced).toBe(1);
      expect(pool.live.has(first)).toBeFalse();
      first.send({ serial: first.seek, frame: frame() });
      const stale = latest.seek;
      b.seek(2);
      latest.send({ failed: true, serial: stale });
      latest.send({ serial: stale, frame: frame() });
      expect(delivered).toBe(0);
      expect(closed).toBe(2);
      const current = frame();
      latest.send({ serial: latest.seek, frame: current });
      expect(b.seek(2)).toBe(current);
      expect(delivered).toBe(1);
      b.cancel();
      expect(closed).toBe(3);
      expect(a.seek(3)).toBe("pending");
      expect(pool.peak).toBe(1);
    } finally {
      a.dispose();
      b.dispose();
    }

    expect(pool.live.size).toBe(0);
  }));

test("UHD ring returns credit before closing duplicate, overflow, trimmed and cleared frames", () => {
  const returned = new Set<VideoFrame>();
  let closed = 0;

  const ring = new ExactFrameRing<VideoFrame>(undefined, undefined, (frame) => {
    expect(returned.has(frame)).toBeFalse();
    returned.add(frame);
  });

  for (const stamp of [0, 1_000, 1_000, 2_000, 3_000]) {
    const frame = picture(stamp, () => {
      expect(returned.delete(frame)).toBeTrue();
      closed++;
    });

    ring.add(frame);
  }

  expect(ring.size).toBe(3);
  ring.trim(0.001);
  ring.dispose();
  expect(closed).toBe(5);
  expect(returned.size).toBe(0);
});

test("one settled playhead primes the first mismatched-rate pictures until play or expiry", () =>
  withWorkers((pool, Playback, sharedPicture) => {
    jest.useFakeTimers();
    const editor = new Playback();
    const other = new Playback();
    const compare = new Playback("comparison");

    try {
      compare.prime(doc, active, 0, fps);
      expect(pool.live.size).toBe(0);
      other.prime(doc, active, 0, fps);
      editor.prime(doc, plain, 3, fps);
      editor.idle();
      editor.prime(doc, plain, 0, fps);
      expect(pool.peak).toBe(1);
      const warm = pool.get("plain");
      warm.send({ type: "opened", serial: warm.serial, result: "ok" });
      warm.send({ type: "rate", serial: warm.serial, fps: 24 });
      const first = picture(0);
      warm.send({ type: "frame", serial: warm.seek, frame: first });
      warm.send({ type: "frame", serial: warm.seek, frame: picture(41_667) });
      editor.idle();
      expect(sharedPicture(warm.url, 0)).toBeUndefined();
      const playing = editor.shot(doc, plain, 1, fps);
      expect(editor.sync(playing, undefined).frame).toBe(first);
      jest.advanceTimersByTime(5000);
      expect(pool.live.has(warm)).toBeTrue();
      editor.idle();
      editor.prime(doc, plain, 0, fps);
      const idle = pool.get("plain");
      idle.send({ type: "frame", serial: idle.seek, frame: picture(0) });
      jest.advanceTimersByTime(3000);
      expect(pool.live.size).toBe(0);
      other.prime(doc, plain, 0, fps);
      const same = pool.get("plain");
      same.send({ type: "opened", serial: same.serial, result: "ok" });
      same.send({ type: "rate", serial: same.serial, fps: 30 });
      other.prime(doc, plain, 1, fps);
      expect(other.shot(doc, plain, 1, fps)).toBeUndefined();
      expect(pool.live.size).toBe(0);
    } finally {
      for (const item of [editor, other, compare]) item.dispose();
      jest.useRealTimers();
    }
  }));
