import { expect, test } from "bun:test";

import { frameAt } from "../src/core/composition.ts";
import { Player, type ScrubDisplay } from "../web/src/lib/player.ts";

function useFakeFrames() {
  const originalNow = Object.getOwnPropertyDescriptor(performance, "now");
  const originalRequest = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
  const originalCancel = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");
  let now = 0;
  let next = 1;
  const frames = new Map<number, FrameRequestCallback>();

  Object.defineProperty(performance, "now", { configurable: true, value: () => now });
  Object.defineProperty(globalThis, "requestAnimationFrame", {
    configurable: true,
    value: (callback: FrameRequestCallback) => {
      const id = next++;
      frames.set(id, callback);

      return id;
    },
  });
  Object.defineProperty(globalThis, "cancelAnimationFrame", {
    configurable: true,
    value: (id: number) => frames.delete(id),
  });

  return {
    advance(ms: number) {
      now += ms;
      const pending = Array.from(frames.values());
      frames.clear();

      for (const callback of pending) callback(now);
    },
    armed: () => frames.size,
    restore() {
      if (originalNow !== undefined) Object.defineProperty(performance, "now", originalNow);
      else Reflect.deleteProperty(performance, "now");

      if (originalRequest !== undefined)
        Object.defineProperty(globalThis, "requestAnimationFrame", originalRequest);
      else Reflect.deleteProperty(globalThis, "requestAnimationFrame");

      if (originalCancel !== undefined)
        Object.defineProperty(globalThis, "cancelAnimationFrame", originalCancel);
      else Reflect.deleteProperty(globalThis, "cancelAnimationFrame");
    },
  };
}

function attachVideo(display?: ScrubDisplay, paused = true) {
  const player = new Player();

  const video: EventTarget & { readyState: number; currentTime: number } = Object.assign(
    new EventTarget(),
    {
      currentTime: 0,
      duration: 10,
      paused,
      play: () => Promise.resolve(),
      muted: false,
      HAVE_CURRENT_DATA: 2,
      readyState: 1,
      currentSrc: "duck.mp4?v=1",
      getAttribute: () => "duck.mp4?v=1",
    },
  );

  // SAFETY: The event target supplies the media properties Player reads during loading and seeking.
  const detach = player.attach(video as HTMLVideoElement, display);

  return { player, video, detach };
}

test("the editor can start background previews when the first frame loads or fails", () => {
  const { video, player } = attachVideo();
  video.dispatchEvent(new Event("loadedmetadata"));
  expect(player.getState().duration).toBe(10);
  expect(player.getState().settledSrc).toBeUndefined();

  video.readyState = 2;
  video.dispatchEvent(new Event("loadeddata"));
  expect(player.getState().settledSrc).toBe("duck.mp4?v=1");

  video.readyState = 1;
  video.dispatchEvent(new Event("timeupdate"));
  expect(player.getState().settledSrc).toBe("duck.mp4?v=1");

  video.readyState = 0;
  video.dispatchEvent(new Event("emptied"));
  expect(player.getState().settledSrc).toBeUndefined();
  video.dispatchEvent(new Event("error"));
  expect(player.getState().settledSrc).toBe("duck.mp4?v=1");
});

test("a paused seek lands inside the requested frame when the browser truncates to microseconds", () => {
  const { video, player, detach } = attachVideo();
  const sample = () => Math.floor((Math.floor(video.currentTime * 1_000_000) * 30) / 1_000_000);
  player.seek(20 / 30);
  expect(sample()).toBe(20);
  video.dispatchEvent(new Event("seeked"));
  expect(player.getState().time).toBe(20 / 30);
  detach?.();
});

test("a paused preview owns the playhead until native playback takes over at the selected time", () => {
  const shown: number[] = [];

  const { video, player } = attachVideo({
    show: () => true,
    seek: (time) => {
      shown.push(time);

      return true;
    },
    release: () => {},
  });

  video.readyState = 2;
  video.dispatchEvent(new Event("loadedmetadata"));
  player.seek(7);
  player.scrub(2);
  player.endScrub();
  video.dispatchEvent(new Event("seeked"));
  expect(shown).toEqual([7, 2]);
  expect(video.currentTime).toBe(0);
  expect(player.getState().time).toBe(2);
  player.play();
  expect(video.currentTime).toBeCloseTo(2, 4);
});

test.each([
  [30, 60, 15, 6],
  [50, 120, 10, 0],
])(
  "%i fps at %i Hz tolerates %i ms of music lag but follows larger drift",
  (fps, hz, latency, phase) => {
    const clock = useFakeFrames();

    try {
      const player = new Player();
      let lag = latency;
      const music = () => Math.max(0, (performance.now() - lag) / 1000);
      const detach = player.attachComposition(music);
      player.updateComposition(10, 16 / 9, 1 / fps);
      player.play();
      clock.advance(phase);

      for (let refresh = 1; refresh <= 60; refresh++) {
        clock.advance(1000 / hz);
        expect(frameAt({ num: fps, den: 1 }, player.getState().time)).toBe(
          Math.floor((refresh * fps) / hz),
        );
      }

      lag = 75;

      for (let refresh = 0; refresh < 60; refresh++) clock.advance(1000 / hz);
      expect(Math.abs(player.getState().time - music())).toBeLessThan(1 / fps);
      detach();
    } finally {
      clock.restore();
    }
  },
);

test("waiting a refresh for a late picture holds the playhead without shifting later frames", () => {
  const clock = useFakeFrames();

  try {
    const player = new Player();
    const fps = { num: 30, den: 1 };
    let available = 0;

    const detach = player.attachComposition(
      () => undefined,
      undefined,
      (_, time) => frameAt(fps, time) > available,
    );

    player.updateComposition(10, 16 / 9, 1 / 30);
    player.play();
    clock.advance(1000 / 60);
    clock.advance(1000 / 60);
    expect(frameAt(fps, player.getState().time)).toBe(0);
    available = 2;
    clock.advance(1000 / 60);
    expect(frameAt(fps, player.getState().time)).toBe(1);
    clock.advance(1000 / 60);
    expect(frameAt(fps, player.getState().time)).toBe(2);
    detach();
  } finally {
    clock.restore();
  }
});

test("a playing composition keeps playing across a detach and re-attach of its canvas", () => {
  const clock = useFakeFrames();

  try {
    const player = new Player();
    const detach = player.attachComposition(() => undefined);
    player.updateComposition(10, 16 / 9, 1 / 30);
    player.play();
    clock.advance(100);

    detach();
    expect(clock.armed()).toBe(0);

    const attach = player.attachComposition(() => undefined);
    player.updateComposition(10, 16 / 9, 1 / 30);
    expect(player.getState().paused).toBeFalse();
    expect(clock.armed()).toBe(1);

    clock.advance(100);
    expect(player.getState().time).toBeCloseTo(0.2, 5);
    attach();
  } finally {
    clock.restore();
  }
});

test("a paused composition stays paused across a detach and re-attach of its canvas", () => {
  const clock = useFakeFrames();

  try {
    const player = new Player();
    const detach = player.attachComposition(() => undefined);
    player.updateComposition(10, 16 / 9, 1 / 30);
    player.seek(2);
    detach();
    const attach = player.attachComposition(() => undefined);
    player.updateComposition(10, 16 / 9, 1 / 30);
    expect(player.getState()).toMatchObject({ paused: true, time: 2 });
    expect(clock.armed()).toBe(0);
    attach();
  } finally {
    clock.restore();
  }
});

test("a composition attached after its canvas was detached in a later task starts paused", async () => {
  const clock = useFakeFrames();

  try {
    const player = new Player();
    const detach = player.attachComposition(() => undefined);
    player.updateComposition(10, 16 / 9, 1 / 30);
    player.play();
    detach();
    await Promise.resolve();
    const attach = player.attachComposition(() => undefined);
    player.updateComposition(10, 16 / 9, 1 / 30);
    expect(player.getState().paused).toBeTrue();
    expect(clock.armed()).toBe(0);
    attach();
  } finally {
    clock.restore();
  }
});

test("a remount that pauses between detach and re-attach still plays once on the next play", () => {
  const clock = useFakeFrames();

  try {
    const player = new Player();
    const detach = player.attachComposition(() => undefined);
    player.updateComposition(10, 16 / 9, 1 / 30);
    player.play();
    detach();
    player.pause();
    const attach = player.attachComposition(() => undefined);
    player.updateComposition(10, 16 / 9, 1 / 30);
    expect(player.getState().paused).toBeTrue();
    expect(clock.armed()).toBe(0);
    player.play();
    expect(player.getState().paused).toBeFalse();
    expect(clock.armed()).toBe(1);
    clock.advance(100);
    expect(player.getState().time).toBeCloseTo(0.1, 5);
    attach();
  } finally {
    clock.restore();
  }
});

test("a composition attached after a playing source video starts paused", () => {
  const clock = useFakeFrames();

  try {
    const { player, detach } = attachVideo(undefined, false);
    expect(player.getState().paused).toBeFalse();
    detach?.();
    const attach = player.attachComposition(() => undefined);
    player.updateComposition(10, 16 / 9, 1 / 30);
    expect(player.getState().paused).toBeTrue();
    expect(clock.armed()).toBe(0);
    attach();
  } finally {
    clock.restore();
  }
});

test("a seek between attaching and updating a composition is not clamped to zero", () => {
  const player = new Player();
  const attach = player.attachComposition(() => undefined);
  player.seek(1.5);
  expect(player.getState().time).toBe(1.5);
  player.updateComposition(10, 16 / 9, 1 / 30);
  expect(player.getState().time).toBe(1.5);
  attach();
});
