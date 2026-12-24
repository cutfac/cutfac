import { expect, test } from "bun:test";

import type { Shot } from "../src/core/composition.ts";
import { NativePlayback } from "../web/src/lib/playback-native.ts";

const fps = { num: 30, den: 1 };

const shot: Shot = {
  from: 0,
  until: 8,
  scene: { id: "clip", frames: 8, background: "#000000", layers: [], video: { src: "clip.mp4" } },
};

function source(frameDuration: number | null = null) {
  // SAFETY: Only these media properties are read outside the stub VideoFrame constructor.
  const element = {
    currentSrc: "clip.mp4",
    videoWidth: 1080,
    videoHeight: 1920,
    paused: false,
    seeking: false,
    readyState: 2,
  } as HTMLVideoElement;

  return Object.assign(element, {
    pts: 0,
    frameDuration,
    broken: false,
    attempts: 0,
    frames: new Array<Picture>(),
  });
}

class Picture {
  readonly codedWidth = 1080;
  readonly codedHeight = 1920;
  readonly timestamp: number;
  readonly duration: number | null;
  closed = false;

  constructor(video: ReturnType<typeof source>) {
    video.attempts++;

    if (video.broken) throw new Error("Frame capture unsupported");
    this.timestamp = video.pts;
    this.duration = video.frameDuration;
    video.frames.push(this);
  }

  close() {
    this.closed = true;
  }
}

function withPlayback(run: (native: NativePlayback, video: ReturnType<typeof source>) => void) {
  const stubs = { VideoFrame: Picture, HTMLMediaElement: { HAVE_CURRENT_DATA: 2 } };

  const saved = Object.keys(stubs).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );

  const native = new NativePlayback();
  const video = source();

  try {
    Object.assign(globalThis, stubs);
    native.bind(shot, video, fps);
    run(native, video);
  } finally {
    native.clear();

    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test("only a one-picture lag can wait, and only for less than two thirds of a film frame", () => {
  withPlayback(({ hold }, video) => {
    video.frameDuration = 33_333;
    expect(hold(0.34 / 30, 1 / 30)).toBe(true);
    expect(hold(0.34 / 30, 1.01 / 30)).toBe(false);
    expect(hold(1.5 / 30, 2 / 30)).toBe(false);
  });
});

test("a cut, pause or seek never waits for the previous picture", () => {
  withPlayback(({ hold }, video) => {
    video.frameDuration = 33_333;
    video.pts = 233_333;
    expect(hold(7.5 / 30, 8 / 30)).toBe(false);
    video.pts = 0;
    Object.assign(video, { paused: true });
    expect(hold(0.5 / 30, 1 / 30)).toBe(false);
    Object.assign(video, { paused: false, seeking: true });
    expect(hold(0.5 / 30, 1 / 30)).toBe(false);
  });
});

test("an adjacent native picture is a miss even when the clock has no refresh to spare", () => {
  withPlayback((native, video) => {
    video.frameDuration = 33_333;
    expect(native.hold(0, 1 / 30)).toBeFalse();
    expect(native.missed(1 / 30)).toBeTrue();
    video.pts = 100_000;
    expect(native.hold(1 / 30, 2 / 30)).toBeFalse();
    expect(native.missed(2 / 30)).toBeTrue();
    expect(native.missed(3 / 30)).toBeFalse();
  });
});

test.each([null, 41_667])(
  "a 24 fps picture still current at film frame 6 cannot delay 30 fps playback (duration %p)",
  (duration) => {
    withPlayback((native, video) => {
      video.frameDuration = duration;
      video.pts = 125_000;
      native.hold(4 / 30, 4.5 / 30);
      video.pts = 166_667;
      native.hold(5 / 30, 5.5 / 30);
      expect(native.hold(5.5 / 30, 6 / 30)).toBe(false);
      expect(native.at(5 / 30)).toBeUndefined();
      expect(native.missed(6 / 30)).toBeFalse();
    });
  },
);

test.each([null, 0, -1])(
  "only distinct timestamps establish cadence when frame duration is %p",
  (duration) => {
    withPlayback((native, video) => {
      video.frameDuration = duration;
      native.hold(0, 0.5 / 30);
      expect(native.hold(0.5 / 30, 1 / 30)).toBe(false);
      video.pts = 33_333;
      native.hold(1 / 30, 1.5 / 30);
      expect(native.hold(1.5 / 30, 2 / 30)).toBe(true);
      expect(native.at(1 / 30)?.timestamp).toBe(33_333);
    });
  },
);

test("advancing, switching shots and clearing release the retained pictures", () => {
  withPlayback((native, video) => {
    native.hold(0, 0.5 / 30);
    video.pts = 33_333;
    native.hold(0.5 / 30, 1 / 30);
    expect(video.frames.map((frame) => frame.closed)).toEqual([true, false]);
    native.bind({ ...shot }, video, fps);
    expect(video.frames[1]?.closed).toBe(true);
    native.hold(1 / 30, 1.5 / 30);
    native.clear();
    expect(video.frames[2]?.closed).toBe(true);
  });
});

test("a capture failure disables snapshots only for that element and source", () => {
  withPlayback((native, video) => {
    video.broken = true;
    native.hold(0, 0.5 / 30);
    native.bind(shot, video, fps);
    native.hold(0.5 / 30, 1 / 30);
    expect(video.attempts).toBe(1);
    const next = source(33_333);
    native.bind(shot, next, fps);
    expect(native.hold(0.5 / 30, 1 / 30)).toBe(true);

    Object.assign(video, { currentSrc: "next.mp4", broken: false, frameDuration: 33_333 });
    native.bind(shot, video, fps);
    expect(native.hold(0.5 / 30, 1 / 30)).toBe(true);
  });
});
