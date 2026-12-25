import { expect, spyOn, test } from "bun:test";

import type { Scene, Visual } from "../src/core/composition.ts";
import type { LiveFilm } from "../web/src/lib/composition-clip.ts";
import {
  CompositionGpuSurface,
  type CompositionPaintInput,
} from "../web/src/lib/composition-gpu.ts";
import { CompositionScenes } from "../web/src/lib/composition-scene3d.ts";
import { planPaintWindow, type PaintWindow } from "../web/src/lib/playback-window.ts";
import type { Loop } from "../web/src/lib/playerState.ts";

const model = {
  kind: "scene3d",
  id: "figure",
  x: 100,
  y: 100,
  width: 120,
  height: 80,
  camera: { fov: 45, position: [0, 0, 5], target: [0, 0, 0] },
  objects: [{ kind: "glb", id: "toy", src: "toy.glb" }],
} as const satisfies Visual;

/** What a fake 3D texture was rendered for. */
interface Rendered {
  layer: string;
  frame: number;
  job: number;
}

interface Shown {
  frame: number;
  current: number;
  textures: Rendered[];
}

interface Options {
  frames: number;
  loop?: Loop;
  spans?: readonly (readonly [string, number, number])[];
}

async function comparisonPainter({ frames, loop, spans = [["figure", 0, frames]] }: Options) {
  const { location } = globalThis;
  Object.assign(globalThis, { location: { search: "?api=http://cutfac.test" } });
  const { CompositionPreviewPaint } = await import("../web/src/lib/composition-preview-paint.ts");
  const { plan } = await import("../web/src/lib/composition-paint.ts");
  Object.assign(globalThis, { location });

  const scene: Scene = {
    id: "intro",
    background: "#000000",
    frames,
    video: { src: "clip.mp4" },
    layers: spans.map(([id, from, until]) => ({ ...model, id, from, until })),
  };

  const doc: LiveFilm = {
    id: "sample",
    dir: "sample",
    revision: "one",
    changes: [],
    assets: { "toy.glb": "one", "clip.mp4": "one" },
    published: false,
    film: {
      version: 1,
      output: "out.mp4",
      width: 320,
      height: 180,
      fps: { num: 30, den: 1 },
      scenes: [scene],
    },
  };

  const shot = plan(doc, 1, 4096)[0]!;
  const tags = new WeakMap<GPUTexture, Rendered>();
  const jobs: { frame: number; started: number; done: boolean; finish(): Promise<void> }[] = [];
  const shown: Shown[] = [];
  const times: number[] = [];

  const render = spyOn(CompositionScenes.prototype, "render").mockImplementation(
    (_device, _scene, frame) => {
      const job = Promise.withResolvers<ReadonlyMap<string, GPUTexture>>();
      const index = jobs.length;

      const textures = new Map(
        spans
          .filter(([, from, until]) => from <= frame && frame < until)
          .map(([layer]) => {
            // SAFETY: an opaque handle that only the stub surface below receives.
            const texture = {} as GPUTexture;
            tags.set(texture, { layer, frame, job: index });

            return [layer, texture];
          }),
      );

      jobs.push({
        frame,
        started: performance.now(),
        done: false,
        async finish() {
          this.done = true;
          job.resolve(textures);
          await job.promise;
        },
      });

      return job.promise;
    },
  );

  const surface = CompositionGpuSurface.prototype;
  const before = Object.getOwnPropertyDescriptors(surface);

  // Like the compositor, every visible 3D layer needs its texture.
  Object.defineProperties(surface, {
    device: { configurable: true, value: {} },
    backend: { configurable: true, value: "webgpu" },
    pressure: { configurable: true, get: () => undefined },
    render: {
      configurable: true,
      value(input: CompositionPaintInput) {
        const textures = input.layers.map(({ layer }) => {
          const texture = input.textures?.get(layer.id);

          return texture && tags.get(texture);
        });

        if (!textures.length || textures.some((tag) => !tag)) return false;
        shown.push({
          frame: input.frame,
          current: stage.current,
          textures: textures.flatMap((tag) => (tag ? [tag] : [])),
        });
        times.push(performance.now());

        return true;
      },
    },
  });

  // SAFETY: only the stub surface receives these handles; a real draw would fail the test.
  const canvas = {} as HTMLCanvasElement;

  let view: PaintWindow = planPaintWindow(shot, undefined, 0, false).window;
  let picture: VideoFrame | undefined;
  let confirmed = -1;
  let selected = -1;

  const stage = {
    current: 0,
    jobs,
    shown,
    times,
    receive(frame: VideoFrame) {
      picture = frame;
    },
    // Like the preview: replan the window, and stop painting a frame once it has been presented.
    draw(advancing = true): boolean {
      const frame = stage.current;

      if (frame < view.from || frame >= view.until)
        view = planPaintWindow(shot, undefined, frame, false).window;

      if (selected !== frame) confirmed = -1;
      selected = frame;

      if (confirmed === frame) return false;
      painter.select(view, frame, true, advancing);
      const input = { ...paint(scene, frame, view), ...(picture && { video: picture }) };
      const rendered = painter.render(doc, input, () => {});

      if (rendered) confirmed = frame;

      return rendered;
    },
    dispose() {
      painter.dispose();
      render.mockRestore();
      Object.defineProperties(surface, before);
    },
  };

  const painter = new CompositionPreviewPaint(
    canvas,
    4096,
    () => stage.draw(false),
    "comparison",
    () => loop,
  );

  return stage;
}

function paint(scene: Scene, frame: number, view: PaintWindow): CompositionPaintInput {
  return {
    width: 320,
    height: 180,
    pixelWidth: 160,
    pixelHeight: 90,
    scene,
    frame,
    fade: 1,
    layers: view.layers,
    getBitmap: () => undefined,
  };
}

// SAFETY: the stub surface only checks that a picture is present.
const decoded = {} as VideoFrame;

type Stage = Awaited<ReturnType<typeof comparisonPainter>>;

interface Clip {
  first: number;
  length: number;
  cost: (job: number) => number;
  refreshes: number;
  // Return a frame to jump to instead of the next refresh's (a seek or a dropped refresh).
  jump?: (frame: number, now: number) => { to: number; advancing: boolean } | undefined;
}

/** Play at 30 fps on 60 Hz refreshes, wrapping at the loop end and finishing renders on time. */
async function play(stage: Stage, { first, length, cost, refreshes, jump }: Clip) {
  using clock = spyOn(performance, "now").mockReturnValue(0);
  let position = 0;
  let previous = first;

  for (let refresh = 0; refresh <= refreshes; refresh++) {
    const now = (refresh * 1000) / 60;
    clock.mockReturnValue(now);

    if (refresh && refresh % 2 === 0) position++;
    const natural = first + (position % length);
    const jumped = jump?.(natural, now);

    if (jumped) position += jumped.to - natural;
    stage.current = first + (position % length);
    // The player seeks to the loop start, so a wrap is no advancing tick either.
    stage.draw(jumped ? jumped.advancing : stage.current >= previous);
    previous = stage.current;

    for (const [i, job] of stage.jobs.entries())
      if (!job.done && job.started + cost(i) <= now + 1e-6) await job.finish();
  }

  return (refreshes * 1000) / 60;
}

/** Longest stretch without a presentation, counting the start and the end. */
function longestGap(times: number[], end: number) {
  const marks = [0, ...times, end];

  return Math.max(...marks.slice(1).map((time, i) => time - marks[i]!));
}

/** Every presentation shows the current frame with textures rendered for exactly that frame. */
function expectCurrent(shown: Shown[]) {
  expect(
    shown.filter(
      ({ frame, current, textures }) =>
        frame !== current || textures.some((texture) => texture.frame !== current),
    ),
  ).toEqual([]);
}

test("comparison 3D slower than the frame rate keeps presenting current frames at a bounded interval", async () => {
  const stage = await comparisonPainter({ frames: 120 });
  stage.receive(decoded);

  try {
    await play(stage, { first: 0, length: 120, cost: () => 50, refreshes: 180 });
    const frames = stage.shown.map((entry) => entry.frame);
    expectCurrent(stage.shown);
    expect(frames.length).toBeGreaterThanOrEqual(30);
    expect(frames[0]).toBeLessThanOrEqual(6);
    expect(Math.max(...frames.slice(1).map((frame, i) => frame - frames[i]!))).toBeLessThanOrEqual(
      3,
    );
  } finally {
    stage.dispose();
  }
});

test("a comparison pane prepares 3D while its video picture is missing and presents it on arrival", async () => {
  const stage = await comparisonPainter({ frames: 30 });
  stage.current = 2;

  try {
    expect(stage.draw()).toBeFalse();
    expect(stage.jobs.map((job) => job.frame)).toEqual([2]);
    await stage.jobs[0]!.finish();
    expect(stage.shown).toEqual([]);
    stage.receive(decoded);
    expect(stage.draw()).toBeTrue();
    expect(stage.shown).toEqual([
      { frame: 2, current: 2, textures: [{ layer: "figure", frame: 2, job: 0 }] },
    ]);
    expect(stage.jobs).toHaveLength(1);
  } finally {
    stage.dispose();
  }
});

test.each([150, 300, 700])(
  "comparison 3D taking %i ms round a 200 ms loop keeps presenting current frames at a bounded interval",
  async (cost) => {
    const stage = await comparisonPainter({ frames: 120, loop: { start: 1, end: 1.2 } });
    stage.receive(decoded);

    try {
      const end = await play(stage, { first: 30, length: 6, cost: () => cost, refreshes: 360 });
      const limit = 2 * (cost + 200) + 100;
      const frames = stage.shown.map((entry) => entry.frame);
      expectCurrent(stage.shown);
      expect(frames.filter((frame, i) => frame === frames[i - 1])).toEqual([]);
      expect(frames.length).toBeGreaterThanOrEqual(Math.floor(end / limit));
      expect(longestGap(stage.times, end)).toBeLessThanOrEqual(limit);
    } finally {
      stage.dispose();
    }
  },
);

test("a loop across a change of 3D content draws each side with its own scene and keeps going", async () => {
  const spans = [
    ["before", 0, 40],
    ["after", 40, 120],
  ] as const;

  const stage = await comparisonPainter({ frames: 120, spans, loop: { start: 1, end: 50 / 30 } });
  stage.receive(decoded);

  try {
    const end = await play(stage, { first: 30, length: 20, cost: () => 100, refreshes: 360 });
    const after = stage.shown.filter((entry) => entry.frame >= 40);
    expectCurrent(stage.shown);
    expect(
      stage.shown.filter(({ frame, textures }) =>
        textures.some(({ layer }) => layer !== (frame < 40 ? "before" : "after")),
      ),
    ).toEqual([]);
    expect(after.length).toBeGreaterThanOrEqual(10);
    // A cut drops one draw in flight: at most two draws and a frame pass without a picture.
    expect(longestGap(stage.times, end)).toBeLessThanOrEqual(2 * 100 + 100);
  } finally {
    stage.dispose();
  }
});

test("a dropped refresh that skips a held frame does not stall the pane until the loop comes round", async () => {
  const stage = await comparisonPainter({ frames: 120, loop: { start: 1, end: 3 } });
  stage.receive(decoded);
  let skipped: number | undefined;

  try {
    const end = await play(stage, {
      first: 30,
      length: 60,
      // After a cold first draw the next one aims far ahead, finishes early and waits.
      cost: (job) => (job ? 30 : 200),
      refreshes: 240,
      jump(frame) {
        const held = stage.jobs.findLast((job) => job.done)?.frame;

        if (skipped !== undefined || held !== frame || stage.shown.length) return undefined;
        skipped = frame;

        return { to: frame + 1, advancing: true };
      },
    });

    expect(skipped).toBeDefined();
    expectCurrent(stage.shown);
    expect(longestGap(stage.times, end)).toBeLessThanOrEqual(700);
  } finally {
    stage.dispose();
  }
});

test("slow frames in a multi-second loop are redrawn instead of waiting for the loop to come round", async () => {
  const stage = await comparisonPainter({ frames: 150, loop: { start: 1, end: 4 } });
  stage.receive(decoded);

  try {
    const end = await play(stage, {
      first: 30,
      length: 90,
      // The second slow draw takes longer than the first led it to expect.
      cost: (job) => [300, 600][job - 10] ?? 20,
      refreshes: 300,
    });

    expectCurrent(stage.shown);
    expect(longestGap(stage.times, end)).toBeLessThanOrEqual(2 * (300 + 600) + 200);
  } finally {
    stage.dispose();
  }
});

test("a forward seek in a loop never shows a picture rendered before it", async () => {
  const stage = await comparisonPainter({ frames: 120, loop: { start: 1, end: 1.4 } });
  stage.receive(decoded);
  let seek: { at: number; jobs: number } | undefined;

  try {
    const end = await play(stage, {
      first: 30,
      length: 12,
      cost: () => 500,
      refreshes: 240,
      jump(frame, now) {
        if (seek || now < 1000 || frame > 36 || stage.jobs.every((job) => job.done))
          return undefined;
        seek = { at: now, jobs: stage.jobs.length };

        return { to: frame + 5, advancing: false };
      },
    });

    const later = stage.shown.filter((_, i) => stage.times[i]! > seek!.at);
    expectCurrent(stage.shown);
    expect(later.filter(({ textures }) => textures.some(({ job }) => job < seek!.jobs))).toEqual(
      [],
    );
    expect(later.length).toBeGreaterThanOrEqual(1);
    expect(longestGap(stage.times, end)).toBeLessThanOrEqual(2 * (500 + 400) + 100);
  } finally {
    stage.dispose();
  }
});
