import { expect, spyOn, test } from "bun:test";

import type { LiveFilm } from "../web/src/lib/composition-clip.ts";
import {
  CompositionGpuSurface,
  type CompositionPaintInput,
} from "../web/src/lib/composition-gpu.ts";

const doc: LiveFilm = {
  id: "slow",
  dir: "slow",
  revision: "one",
  changes: [],
  published: false,
  assets: {},
  film: {
    version: 1,
    output: "out.mp4",
    width: 320,
    height: 180,
    fps: { num: 30, den: 1 },
    scenes: [{ id: "fx", frames: 90, background: "#000000", grade: { exposure: 1 }, layers: [] }],
  },
};

class Media extends EventTarget {
  paused = true;
  readyState = 0;
  currentTime = 0;
  src = "";
  play() {
    this.paused = false;

    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  removeAttribute() {
    this.src = "";
  }
  load() {}
}

test("playback that starts on the painted frame keeps the GPU surface until a real pause idles", async () => {
  let now = 0;
  let nextTimer = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const frames = new Map<number, FrameRequestCallback>();

  const advance = (ms: number) => {
    now += ms;

    for (const [id, timer] of [...timers].toSorted(([, a], [, b]) => a.at - b.at)) {
      if (timer.at > now || !timers.has(id)) continue;
      timers.delete(id);
      timer.run();
    }

    const due = [...frames.values()];
    frames.clear();

    for (const callback of due) callback(now);
  };

  const stubs = {
    location: { search: "", href: "https://preview.test/" },
    document: { createElement: () => new Media() },
    HTMLMediaElement: { HAVE_CURRENT_DATA: 2 },
    devicePixelRatio: 1,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      const id = nextTimer++;
      frames.set(id, callback);

      return id;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    setTimeout: (run: () => void, ms = 0) => {
      const id = nextTimer++;
      timers.set(id, { at: now + ms, run });

      return id;
    },
    clearTimeout: (id?: number) => {
      if (id !== undefined) timers.delete(id);
    },
  };

  const globals = Object.getOwnPropertyDescriptors(globalThis);
  const surface = CompositionGpuSurface.prototype;
  const original = Object.getOwnPropertyDescriptors(surface);
  const shown: { frame: number; on: CompositionGpuSurface }[] = [];
  const clock = spyOn(performance, "now").mockImplementation(() => now);
  const disposed = spyOn(surface, "dispose");
  // SAFETY: a fulfilled queue fence stands in for the GPU; presentation goes to `shown`.
  const queue = { onSubmittedWorkDone: () => Promise.resolve() } as GPUQueue;

  Object.defineProperties(surface, {
    device: { configurable: true, value: { queue } },
    backend: { configurable: true, value: "webgpu" },
    render: {
      configurable: true,
      value(this: CompositionGpuSurface, input: CompositionPaintInput) {
        shown.push({ frame: input.frame, on: this });

        return true;
      },
    },
  });
  Object.assign(globalThis, stubs);

  const { CompositionPreview } = await import("../web/src/lib/composition-preview.ts");
  const { Player } = await import("../web/src/lib/player.ts");
  const player = new Player();
  // SAFETY: the preview reads only the canvas width; drawing goes to the GPU surface stub.
  const canvas = { clientWidth: 320 } as HTMLCanvasElement;
  const preview = new CompositionPreview(canvas, player, () => {});

  try {
    preview.update(doc);
    expect(shown.map(({ frame }) => frame)).toEqual([0]);
    const warm = shown[0]!.on;

    advance(740);
    player.play();
    advance(20);
    expect(player.getState().time).toBeLessThan(1 / 30);
    expect(disposed).not.toHaveBeenCalled();

    advance(20);
    expect(shown.map(({ frame }) => frame)).toEqual([0, 1]);
    expect(shown[1]!.on).toBe(warm);

    player.pause();
    advance(749);
    expect(disposed).not.toHaveBeenCalled();
    advance(1);
    expect(disposed).toHaveBeenCalledTimes(1);
  } finally {
    preview.dispose();
    clock.mockRestore();
    disposed.mockRestore();
    Object.defineProperties(surface, original);

    for (const key of Object.keys(stubs)) {
      const descriptor = globals[key];

      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
