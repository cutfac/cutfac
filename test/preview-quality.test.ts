import { expect, spyOn, test } from "bun:test";

import type { Visual } from "../src/core/composition.ts";
import {
  CompositionGpuSurface,
  type CompositionPaintInput,
} from "../web/src/lib/composition-gpu.ts";
import { CompositionScenes } from "../web/src/lib/composition-scene3d.ts";
import { onFramePainted, paintedFrame } from "../web/src/lib/frame-paint.ts";
import { planPaintWindow } from "../web/src/lib/playback-window.ts";
import { previewBusy, setPreviewDemand } from "../web/src/lib/preview-priority.ts";
import { PreviewQuality } from "../web/src/lib/preview-quality.ts";
import { syncComparison } from "../web/src/lib/side-by-side.ts";
import { decoders, doc, stage } from "./previewMediaSupport.ts";

test("UHD backs off only under sustained load, recovers slowly, and pauses at full size", async () => {
  const quality = new PreviewQuality();
  const play = () => quality.scale(3840, 2160, true);
  // SAFETY: a fulfilled queue fence isolates the cost of CPU submission.
  const queue = { onSubmittedWorkDone: () => Promise.resolve() } as GPUQueue;

  const feed = async (count: number, ms: number) => {
    for (let i = 0; i < count; i++) {
      play();
      quality.admit(queue, () => {});
      quality.submitted(ms, 1000 / 30);
      await Promise.resolve();
    }
  };

  await feed(150, 35.7);
  await feed(2, 70);
  expect(play()).toBe(1);
  await feed(10, 50);
  const reduced = play();
  expect(reduced).toBeLessThan(1);
  await feed(30, 12);
  expect(play()).toBe(reduced);
  await feed(90, 12);
  expect(play()).toBe(1);
  await feed(100, 50);
  expect(play()).toBe(0.5);
  expect(quality.scale(3840, 2160, false)).toBe(1);
  await feed(100, 50);
  expect(quality.scale(1080, 1920, true)).toBe(1);
});

test("cheap UHD submissions are bounded by GPU completion and resume only the latest picture", async () => {
  const { location } = globalThis;
  Object.assign(globalThis, { location: { search: "", href: "https://preview.test/" } });
  const { CompositionPreviewPaint } = await import("../web/src/lib/composition-preview-paint.ts");
  const { plan } = await import("../web/src/lib/composition-paint.ts");
  Object.assign(globalThis, { location });
  const scene = { id: "fx", frames: 90, background: "#000000", grade: { exposure: 1 }, layers: [] };
  const film = { ...doc, film: { ...doc.film, scenes: [scene] } };
  const view = planPaintWindow(plan(film, 1, 4096)[0]!, undefined, 0, false).window;
  const shown: { frame: number; width: number }[] = [];
  const fences: ReturnType<typeof Promise.withResolvers<void>>[] = [];

  const queue = {
    onSubmittedWorkDone() {
      const fence = Promise.withResolvers<void>();
      fences.push(fence);

      return fence.promise;
    },
  };

  const surface = CompositionGpuSurface.prototype;
  const before = Object.getOwnPropertyDescriptors(surface);
  using clock = spyOn(performance, "now").mockReturnValue(0);
  let latest = 0;
  let wakes = 0;

  // SAFETY: all presentation goes to the fake GPU surface, not the canvas.
  const painter = new CompositionPreviewPaint({} as HTMLCanvasElement, 4096, () => {
    wakes++;
    draw(latest);
  });

  function draw(frame: number, playing = true, width = 3840) {
    latest = frame;
    painter.select(view, frame, playing, playing);

    return painter.render(
      film,
      {
        scene,
        frame,
        width: 3840,
        height: 2160,
        pixelWidth: width,
        pixelHeight: (width * 9) / 16,
        layers: [],
        getBitmap: () => undefined,
        fade: 1,
      },
      () => {},
    );
  }

  Object.defineProperties(surface, {
    device: { configurable: true, value: { queue } },
    backend: { configurable: true, value: "webgpu" },
    render: {
      configurable: true,
      value(input: CompositionPaintInput) {
        shown.push({ frame: input.frame, width: input.pixelWidth });

        return true;
      },
    },
  });

  try {
    for (let index = 0; index < 12; index++) draw(index);
    expect(shown.length).toBeLessThanOrEqual(3);
    expect(shown.length).toBeGreaterThan(0);
    expect(wakes).toBe(0);

    for (let i = 0; i < 10; i++) {
      clock.mockReturnValue((i + 1) * 70);
      const fence = fences.shift()!;
      fence.resolve();
      await fence.promise;
      expect(shown.at(-1)?.frame).toBe(11 + i);
      expect(draw(12 + i)).toBeFalse();
    }

    expect(shown.at(-1)!.width).toBeLessThan(3840);
    expect(draw(30, false)).toBeTrue();
    expect(shown.at(-1)).toEqual({ frame: 30, width: 3840 });
    const atPause = wakes;

    for (const fence of fences.splice(0)) {
      fence.resolve();
      await fence.promise;
    }

    expect(wakes).toBe(atPause);
    expect(draw(31, true, 1920)).toBeTrue();
    expect(fences).toHaveLength(0);
    expect(draw(32)).toBeTrue();
    const lost = fences.shift()!;
    lost.reject(new Error("device lost"));
    await lost.promise.catch(() => {});
    expect(painter.failure).toBe("gpuError");
    expect(shown.at(-1)?.frame).toBe(32);
  } finally {
    painter.dispose();
    Object.defineProperties(surface, before);
  }
});

test("a playable native picture ahead of the clock is displayed but not acknowledged as the target", async () => {
  using view = await stage();
  expect(view.ack()).toBe(0);
  view.player.play();
  view.video.pts = 66_667;
  view.player.seek(1 / 30);
  expect(view.drawn.at(-1)).toBe(66_667);
  expect(view.ack()).toBeUndefined();
  view.player.seek(2 / 30);
  expect(view.ack()).toBe(2);
  expect(view.errors).toEqual([]);
});

test("a held refresh repaints its clock frame when the late native picture arrives", async () => {
  using clock = spyOn(performance, "now").mockReturnValue(0);
  using view = await stage();

  const tick = (ms: number) => {
    clock.mockReturnValue(ms);
    view.flush();
  };

  Object.assign(view.video, { videoWidth: 1920, videoHeight: 1080 });
  view.player.play();
  tick(17);
  view.video.pts = 33_333;
  tick(34);
  expect(view.ack()).toBe(1);
  tick(51);
  tick(68);
  tick(85);
  expect(view.drawn.at(-1)).toBe(33_333);
  expect(view.ack()).toBeUndefined();
  view.video.pts = 66_667;
  tick(102);
  expect(view.drawn.at(-1)).toBe(66_667);
  expect(view.ack()).toBe(2);
  view.video.pts = 100_000;
  tick(119);
  expect(view.drawn.at(-1)).toBe(100_000);
  expect(view.ack()).toBe(3);
  expect(view.errors).toEqual([]);
});

test("replacing a paused source stamp waits for that source, even if old pixels are still drawable", async () => {
  using view = await stage();
  expect(view.ack()).toBe(0);
  expect(previewBusy()).toBeFalse();
  const count = view.drawn.length;
  view.preview.update({ ...doc, assets: { "clip.webm": "b" } });
  expect(previewBusy()).toBeTrue();
  expect(view.ack()).toBeUndefined();
  view.video.dispatchEvent(new Event("seeked"));
  expect(view.drawn).toHaveLength(count);
  view.video.load();
  expect(view.ack()).toBe(0);
  expect(previewBusy()).toBeFalse();
  expect(view.errors).toEqual([]);
});

test("a completed native seek must display the requested picture before it confirms the frame", async () => {
  using view = await stage();
  view.video.seeking = true;
  view.player.seek(1 / 30);
  view.player.seek(2 / 30);
  expect(previewBusy()).toBeTrue();
  view.video.seeking = false;
  view.video.pts = 33_333;
  view.video.dispatchEvent(new Event("seeked"));
  expect(view.ack()).toBeUndefined();
  view.video.pts = 66_666;
  view.video.dispatchEvent(new Event("seeked"));
  expect(view.drawn.at(-1)).toBe(66_666);
  expect(view.ack()).toBe(2);
  expect(previewBusy()).toBeFalse();
});

test("a small-budget comparison yields to a playhead and wakes at the latest paused target", async () => {
  using view = await stage(16 * 1024 * 1024);
  const owner = {};
  const count = view.drawn.length;
  setPreviewDemand(owner, true);

  try {
    view.player.seek(1 / 30);
    view.player.seek(2 / 30);
    expect(view.drawn).toHaveLength(count);
    expect(view.ack()).toBeUndefined();
  } finally {
    setPreviewDemand(owner, false);
  }

  view.flush();
  view.video.pts = 66_667;
  view.video.load();
  expect(view.ack()).toBe(2);
  view.player.play();
  expect(previewBusy()).toBeFalse();
});

test("the settled playhead keeps one playback worker warm across media readiness and a visual edit", async () => {
  const { streams, Decoder } = decoders();

  {
    using view = await stage(undefined, Decoder);
    expect(view.ack()).toBe(0);
    expect(streams).toHaveLength(1);
    view.video.dispatchEvent(new Event("seeked"));
    const scene = { ...doc.film.scenes[0]!, background: "#ffffff" };
    view.preview.update({ ...doc, film: { ...doc.film, scenes: [scene] } });
    expect(view.ack()).toBe(0);
    view.player.play();
    expect(streams).toHaveLength(1);
    expect(streams[0]?.closed).toBeFalse();
  }

  expect(streams[0]?.closed).toBeTrue();
});

const figure: Visual = {
  kind: "scene3d",
  id: "figure",
  x: 100,
  y: 100,
  width: 120,
  height: 80,
  camera: { fov: 45, position: [0, 0, 5], target: [0, 0, 0] },
  objects: [{ kind: "glb", id: "toy", src: "toy.glb" }],
};

test("a native comparison pane keeps its pending 3D picture through ticks its video lags behind", async () => {
  using clock = spyOn(performance, "now").mockReturnValue(0);
  using view = await stage(16 * 1024 * 1024);
  const rendered = new WeakMap<GPUTexture, number>();
  const jobs: { due: number; finish: () => Promise<void> }[] = [];
  const shown: { frame: number; texture: number | undefined }[] = [];
  const acks: number[] = [];

  const scenes = spyOn(CompositionScenes.prototype, "render").mockImplementation(
    (_device, _scene, frame) => {
      // SAFETY: an opaque handle that only the stub surface below receives.
      const texture = {} as GPUTexture;
      rendered.set(texture, frame);
      const job = Promise.withResolvers<ReadonlyMap<string, GPUTexture>>();

      jobs.push({
        due: performance.now() + 25,
        async finish() {
          job.resolve(new Map([["figure", texture]]));
          await job.promise;
        },
      });

      return job.promise;
    },
  );

  const surface = CompositionGpuSurface.prototype;
  const before = Object.getOwnPropertyDescriptors(surface);
  const queue = { onSubmittedWorkDone: () => Promise.resolve() };

  Object.defineProperties(surface, {
    device: { configurable: true, value: { queue } },
    backend: { configurable: true, value: "webgpu" },
    pressure: { configurable: true, get: () => undefined },
    render: {
      configurable: true,
      value(input: CompositionPaintInput) {
        const texture = input.textures?.get("figure");

        if (!texture) return false;
        shown.push({ frame: input.frame, texture: rendered.get(texture) });

        return true;
      },
    },
  });

  const unwatch = onFramePainted(view.player, () => acks.push(paintedFrame(view.player)!.index));

  try {
    Object.assign(view.video, { videoWidth: 1920, videoHeight: 1080 });
    const scene = { ...doc.film.scenes[0]!, layers: [figure] };
    view.preview.update({ ...doc, film: { ...doc.film, scenes: [scene] } });
    syncComparison([view.player], 0, true);

    for (let refresh = 1; refresh <= 60; refresh++) {
      const now = (refresh * 1000) / 60;
      const frame = Math.floor(refresh / 2);
      clock.mockReturnValue(now);
      // The decoded picture reaches each new frame one refresh after the clock does.
      view.video.pts = Math.round(((refresh % 2 ? frame : frame - 1) * 1_000_000) / 30);
      view.flush();

      for (const job of jobs.filter((pending) => pending.due <= now)) {
        jobs.splice(jobs.indexOf(job), 1);
        await job.finish();
      }
    }

    const confirmed = new Set(acks.filter((index) => shown.some(({ frame }) => frame === index)));
    expect(shown.filter(({ frame, texture }) => texture !== frame)).toEqual([]);
    expect(confirmed.size).toBeGreaterThanOrEqual(5);
  } finally {
    unwatch();
    scenes.mockRestore();
    Object.defineProperties(surface, before);
  }
});
