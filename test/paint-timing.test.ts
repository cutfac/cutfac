import { expect, test } from "bun:test";

test("paint timing starts at the input timestamp and emits shown measures at the second rAF", async () => {
  const originalNow = Object.getOwnPropertyDescriptor(performance, "now");
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  const originalAnimationFrame = Object.getOwnPropertyDescriptor(
    globalThis,
    "requestAnimationFrame",
  );

  let now = 0;
  let nextFrame = 1;
  const frames: Array<FrameRequestCallback> = [];

  Object.defineProperty(performance, "now", { configurable: true, value: () => now });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => (key === "cutfac.timing" ? "1" : null) },
  });
  Object.defineProperty(globalThis, "requestAnimationFrame", {
    configurable: true,
    value: (callback: FrameRequestCallback) => {
      frames.push(callback);

      return nextFrame++;
    },
  });

  try {
    const timingUrl = "../web/src/lib/paint-timing.ts?fresh";
    const timing: typeof import("../web/src/lib/paint-timing.ts") = await import(timingUrl);

    expect(timing.timingEnabled).toBe(true);
    performance.clearMeasures();

    timing.markCause("edit", 50);
    now = 110;
    timing.notePainted("exact");

    const paint = performance.getEntriesByName("cutfac:edit:exact", "measure")[0];
    const firstPaint = performance.getEntriesByName("cutfac:edit:first", "measure")[0];

    expect(paint?.startTime).toBe(50);
    expect(paint?.duration).toBe(60);
    expect(firstPaint?.startTime).toBe(50);
    expect(firstPaint?.duration).toBe(60);
    expect(performance.getEntriesByName("cutfac:edit:exact-shown", "measure")).toHaveLength(0);

    const firstFrame = frames.splice(0);

    expect(firstFrame.length).toBeGreaterThan(0);

    for (const callback of firstFrame) callback(116);

    expect(performance.getEntriesByName("cutfac:edit:exact-shown", "measure")).toHaveLength(0);

    const secondFrame = frames.splice(0);

    expect(secondFrame.length).toBeGreaterThan(0);

    for (const callback of secondFrame) callback(133);

    const shown = performance.getEntriesByName("cutfac:edit:exact-shown", "measure")[0];
    const firstShown = performance.getEntriesByName("cutfac:edit:first-shown", "measure")[0];

    expect(shown?.startTime).toBe(50);
    expect(shown?.duration).toBe(83);
    expect(firstShown?.startTime).toBe(50);
    expect(firstShown?.duration).toBe(83);

    now = 500;
    timing.markCause("switch");
    now = 506;
    timing.notePainted("exact");

    const fallback = performance.getEntriesByName("cutfac:switch:exact", "measure")[0];

    expect(fallback?.startTime).toBe(500);
    expect(fallback?.duration).toBe(6);
  } finally {
    performance.clearMeasures();

    if (originalNow !== undefined) Object.defineProperty(performance, "now", originalNow);

    if (originalLocalStorage !== undefined)
      Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");

    if (originalAnimationFrame !== undefined)
      Object.defineProperty(globalThis, "requestAnimationFrame", originalAnimationFrame);
    else Reflect.deleteProperty(globalThis, "requestAnimationFrame");
  }
});
