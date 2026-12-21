import { expect, test } from "bun:test";

import { Option } from "effect";

import { captureFrame, frameSize, registerFrameCanvas } from "../web/src/lib/frame-capture.ts";
import { noteFramePainted } from "../web/src/lib/frame-paint.ts";
import { Player } from "../web/src/lib/player.ts";

const FPS = { num: 30, den: 1 };

class FakeOffscreenCanvas {
  static drawn: HTMLCanvasElement[] = [];
  static sizes: Array<{ width: number; height: number }> = [];
  static encodes: Array<ImageEncodeOptions | undefined> = [];
  static fail = false;
  width: number;
  height: number;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    FakeOffscreenCanvas.sizes.push({ width, height });
  }

  getContext() {
    return {
      drawImage: (source: HTMLCanvasElement) => {
        FakeOffscreenCanvas.drawn.push(source);
      },
    };
  }

  convertToBlob(options?: ImageEncodeOptions) {
    if (FakeOffscreenCanvas.fail) return Promise.reject(new Error("encode failed"));

    FakeOffscreenCanvas.encodes.push(options);

    return Promise.resolve(new Blob(["jpeg"], { type: options?.type ?? "image/jpeg" }));
  }
}

async function withFakeOffscreen(run: () => Promise<void>) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas");
  FakeOffscreenCanvas.drawn = [];
  FakeOffscreenCanvas.sizes = [];
  FakeOffscreenCanvas.encodes = [];
  FakeOffscreenCanvas.fail = false;
  Object.defineProperty(globalThis, "OffscreenCanvas", {
    configurable: true,
    value: FakeOffscreenCanvas,
  });

  try {
    await run();
  } finally {
    if (original !== undefined) Object.defineProperty(globalThis, "OffscreenCanvas", original);
    else Reflect.deleteProperty(globalThis, "OffscreenCanvas");
  }
}

// SAFETY: captureFrame reads only width and height from the source canvas.
const fakeCanvas = (width: number, height: number) => ({ width, height }) as HTMLCanvasElement;

test("frameSize fits portrait, landscape and square inside the bounds", () => {
  expect(frameSize(1080, 1920)).toEqual({ width: 540, height: 960 });
  expect(frameSize(1920, 1080)).toEqual({ width: 960, height: 540 });
  expect(frameSize(1080, 1080)).toEqual({ width: 540, height: 540 });
});

test("frameSize keeps small frames, rounds odd sizes and never upscales", () => {
  expect(frameSize(320, 240)).toEqual({ width: 320, height: 240 });
  expect(frameSize(300, 500)).toEqual({ width: 300, height: 500 });
  expect(frameSize(1000, 333)).toEqual({ width: 960, height: 320 });
  expect(frameSize(777, 1333)).toEqual({ width: 540, height: 926 });
});

test("frameSize returns zero for empty or invalid input", () => {
  expect(frameSize(0, 1920)).toEqual({ width: 0, height: 0 });
  expect(frameSize(1080, 0)).toEqual({ width: 0, height: 0 });
  expect(frameSize(Number.NaN, 1920)).toEqual({ width: 0, height: 0 });
  expect(frameSize(1920, Number.NaN)).toEqual({ width: 0, height: 0 });
});

test("captureFrame returns none for an unregistered player", async () => {
  await withFakeOffscreen(async () => {
    expect(Option.isNone(await captureFrame(new Player()))).toBe(true);
    expect(FakeOffscreenCanvas.drawn).toEqual([]);
  });
});

test("captureFrame returns none for a zero-size canvas", async () => {
  await withFakeOffscreen(async () => {
    const player = new Player();
    const canvas = fakeCanvas(0, 1920);
    const unregister = registerFrameCanvas(player, canvas);
    noteFramePainted(player, canvas, 0, FPS);

    try {
      expect(Option.isNone(await captureFrame(player))).toBe(true);
      expect(FakeOffscreenCanvas.drawn).toEqual([]);
      expect(FakeOffscreenCanvas.sizes).toEqual([]);
    } finally {
      unregister();
    }
  });
});

test("the latest canvas registered for a player is captured at frameSize", async () => {
  await withFakeOffscreen(async () => {
    const player = new Player();
    const first = fakeCanvas(1080, 1920);
    const second = fakeCanvas(1920, 1080);
    const unregisterFirst = registerFrameCanvas(player, first);
    const unregisterSecond = registerFrameCanvas(player, second);
    noteFramePainted(player, second, 0, FPS);

    try {
      expect(Option.isSome(await captureFrame(player))).toBe(true);
      expect(FakeOffscreenCanvas.drawn).toEqual([second]);
      expect(FakeOffscreenCanvas.sizes).toEqual([{ width: 960, height: 540 }]);
      expect(FakeOffscreenCanvas.encodes).toEqual([{ type: "image/jpeg", quality: 0.8 }]);
    } finally {
      unregisterFirst();
      unregisterSecond();
    }
  });
});

test("unregistering a stale canvas keeps the newer one", async () => {
  await withFakeOffscreen(async () => {
    const player = new Player();
    const first = fakeCanvas(1080, 1920);
    const second = fakeCanvas(1920, 1080);
    const unregisterFirst = registerFrameCanvas(player, first);
    const unregisterSecond = registerFrameCanvas(player, second);
    noteFramePainted(player, second, 0, FPS);

    unregisterFirst();
    expect(Option.isSome(await captureFrame(player))).toBe(true);
    expect(FakeOffscreenCanvas.drawn).toEqual([second]);

    unregisterSecond();
    expect(Option.isNone(await captureFrame(player))).toBe(true);
  });
});

test("captureFrame returns none when encoding fails", async () => {
  await withFakeOffscreen(async () => {
    const player = new Player();
    const canvas = fakeCanvas(1080, 1920);
    const unregister = registerFrameCanvas(player, canvas);
    noteFramePainted(player, canvas, 0, FPS);
    FakeOffscreenCanvas.fail = true;

    try {
      expect(Option.isNone(await captureFrame(player))).toBe(true);
    } finally {
      unregister();
    }
  });
});

test("captureFrame returns none while the canvas has never been painted", async () => {
  await withFakeOffscreen(async () => {
    const player = new Player();
    const unregister = registerFrameCanvas(player, fakeCanvas(300, 150));

    try {
      expect(Option.isNone(await captureFrame(player))).toBe(true);
      expect(FakeOffscreenCanvas.drawn).toEqual([]);
    } finally {
      unregister();
    }
  });
});

test("captureFrame captures a canvas painted at the player's frame", async () => {
  await withFakeOffscreen(async () => {
    const player = new Player();
    const canvas = fakeCanvas(1080, 1920);
    const unregister = registerFrameCanvas(player, canvas);
    player.restore(1, false);
    noteFramePainted(player, canvas, 30, FPS);

    try {
      expect(Option.isSome(await captureFrame(player))).toBe(true);
      expect(FakeOffscreenCanvas.drawn).toEqual([canvas]);
      expect(FakeOffscreenCanvas.encodes).toEqual([{ type: "image/jpeg", quality: 0.8 }]);
    } finally {
      unregister();
    }
  });
});

test("captureFrame returns none when the painted frame is not the player's frame", async () => {
  await withFakeOffscreen(async () => {
    const player = new Player();
    const canvas = fakeCanvas(1080, 1920);
    const unregister = registerFrameCanvas(player, canvas);
    player.restore(1, false);
    noteFramePainted(player, canvas, 5, FPS);

    try {
      expect(Option.isNone(await captureFrame(player))).toBe(true);
      expect(FakeOffscreenCanvas.drawn).toEqual([]);
    } finally {
      unregister();
    }
  });
});
