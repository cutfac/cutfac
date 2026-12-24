import { expect } from "bun:test";

import { Deferred, Effect, Fiber, Option } from "effect";

import { defineVideo } from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { CommandFailed } from "../src/core/errors.ts";
import { sceneStills } from "../src/core/filmRowStills.ts";
import { GpuFrameExporter, type GpuFrameJob } from "../src/core/gpuFrameExporter.ts";
import { createItem } from "../src/core/items.ts";
import { ffmpeg } from "../src/core/media.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { cut, live, loud, publish } from "./compositionTimingSupport.ts";

const gpuFilm = () =>
  cut(
    [
      {
        kind: "box",
        id: "panel",
        x: 0,
        y: 0,
        width: 40,
        height: 40,
        color: "#ffffff",
        rotation: 30,
      },
    ],
    12,
  );

const frames = Effect.fnUntraced(function* (count: number) {
  const ws = yield* Workspace;
  const file = `frames-${count}.mp4`;
  yield* ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "color=c=red:s=160x90:r=30",
    "-frames:v",
    String(count),
    "-an",
    "-c:v",
    "libx264",
    "-bf",
    "0",
    "-video_track_timescale",
    "1000000",
    yield* ws.abs(file),
  ]);

  return file;
});

const copyFrames = (file: string) =>
  Effect.fnUntraced(
    function* ({ destination }: GpuFrameJob) {
      const ws = yield* Workspace;
      yield* ws.copy(file, destination);
    },
    Effect.mapError((error) => new CommandFailed({ message: error.message })),
  );

const videoHash = Effect.fnUntraced(function* (file: string) {
  const ws = yield* Workspace;

  return yield* runChecked("ffmpeg", [
    "-v",
    "error",
    "-i",
    yield* ws.regularFile(file),
    "-map",
    "0:v:0",
    "-c",
    "copy",
    "-f",
    "streamhash",
    "-",
  ]);
});

live("a GPU range pins its model and music without opening an unrelated missing video", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "GPU selection" });
    const ws = yield* Workspace;
    const music = "tone.wav";
    yield* ffmpeg(["-f", "lavfi", "-i", "sine=r=48000:d=1", yield* ws.abs(`${item.dir}/${music}`)]);
    const model = "cube.gltf";
    yield* ws.writeText(
      `${item.dir}/${model}`,
      '{"asset":{"version":"2.0"},"scenes":[{"nodes":[]}]}',
    );

    const base = cut(
      [
        {
          kind: "scene3d",
          id: "stage",
          x: 80,
          y: 45,
          width: 160,
          height: 90,
          camera: { fov: 45, position: [0, 0, 5], target: [0, 0, 0] },
          objects: [{ id: "cube", kind: "glb", src: model }],
        },
      ],
      12,
    );

    const film = defineVideo({
      ...base,
      fps: { num: 30000, den: 1001 },
      music: { src: music },
      scenes: [
        {
          id: "intro",
          frames: 14,
          background: "#000000",
          layers: [],
          video: { src: "missing.mp4" },
        },
        ...base.scenes,
      ],
    });

    const range = { from: 14, until: 26 };
    const source = yield* frames(12);
    const original = yield* ws.regularFile(`${item.dir}/${model}`);
    const missing = `${item.dir}/missing.mp4`;
    yield* ws.copy(source, missing);
    yield* saveFilm(item, film, undefined);
    yield* ws.remove(missing);

    const render = Effect.fnUntraced(function* (selection?: typeof range) {
      const doc = Option.getOrThrow(yield* liveComposition(item));
      const plan = yield* exportPlan(item, doc.revision, selection);

      return yield* exportComposition(item, plan, () => Effect.void);
    });

    const result = yield* render(range).pipe(
      Effect.provideService(GpuFrameExporter, {
        render: Effect.fnUntraced(function* (job) {
          expect(job.range).toEqual(range);
          expect(job.film).toEqual(film);
          const pin = job.assets.get(model);
          expect(pin?.path).toStartWith(ws.root);
          expect(pin?.path).not.toBe(original);
          yield* copyFrames(source)(job);
        }),
      }),
    );

    expect(yield* videoHash(result.output)).toBe(yield* videoHash(source));
    const pcm = yield* ws.abs("sound.raw");
    yield* ffmpeg(["-i", yield* ws.abs(result.output), "-vn", "-ac", "1", "-f", "s16le", pcm]);
    const bytes = yield* ws.peekBytes(pcm, 4096);
    expect(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2).some(loud)).toBeTrue();

    const whole = yield* Effect.flip(
      render().pipe(Effect.provideService(GpuFrameExporter, { render: copyFrames(source) })),
    );

    expect(whole.message).toContain("missing.mp4");
    yield* ws.writeText(
      `${item.dir}/${model}`,
      '{"asset":{"version":"2.0"},"buffers":[{"byteLength":4,"uri":"cube.bin"}]}',
    );

    const invalid = yield* Effect.flip(
      render(range).pipe(Effect.provideService(GpuFrameExporter, { render: copyFrames(source) })),
    );

    expect(invalid.message).toContain("self-contained");
  }),
);

live("a published GPU film never masks a missing, failed or short render with a cache hit", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Keep master" });
    const ws = yield* Workspace;
    const source = yield* frames(12);

    const result = yield* publish(item, gpuFilm()).pipe(
      Effect.provideService(GpuFrameExporter, { render: copyFrames(source) }),
    );

    const digest = yield* ws.digest(result.output);
    const doc = Option.getOrThrow(yield* liveComposition(item));
    const plan = yield* exportPlan(item, doc.revision);
    const failure = Effect.flip(exportComposition(item, plan, () => Effect.void));
    expect((yield* failure).message).toContain("Cutfac Desktop");

    const failed = yield* failure.pipe(
      Effect.provideService(GpuFrameExporter, {
        render: () => Effect.fail(new CommandFailed({ message: "GPU unavailable" })),
      }),
    );

    expect(failed.message).toContain("GPU unavailable");

    const short = yield* failure.pipe(
      Effect.provideService(GpuFrameExporter, { render: copyFrames(yield* frames(2)) }),
    );

    expect(short.message).toContain("Export mismatch");
    expect(yield* ws.digest(result.output)).toBe(digest);
  }),
);

live("interrupting a GPU job discards its partial video and leaves the master unpublished", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Cancel GPU" });
    const ws = yield* Workspace;
    const started = yield* Deferred.make<string, CommandFailed>();
    const film = gpuFilm();

    const fiber = yield* publish(item, film).pipe(
      Effect.provideService(GpuFrameExporter, {
        render: Effect.fnUntraced(function* ({ destination }) {
          yield* ws.writeText(destination, "partial").pipe(Effect.orDie);
          yield* Deferred.succeed(started, destination);

          return yield* Effect.never;
        }),
      }),
      Effect.ensuring(
        Deferred.fail(
          started,
          new CommandFailed({ message: "Export ended before GPU rendering." }),
        ),
      ),
      Effect.forkChild,
    );

    const file = yield* Deferred.await(started);
    yield* Fiber.interrupt(fiber);
    expect(yield* ws.exists(file)).toBeFalse();
    expect(yield* ws.exists(`${item.dir}/${film.output}`)).toBeFalse();
  }),
);

live("unpublished row stills use the GPU at the requested absolute frame", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "GPU still" });
    const base = gpuFilm();

    const film = defineVideo({
      ...base,
      music: { src: "missing.wav" },
      scenes: [{ id: "intro", frames: 5, background: "#000000", layers: [] }, ...base.scenes],
    });

    const ws = yield* Workspace;
    const missing = `${item.dir}/missing.wav`;
    yield* ws.writeText(missing, "unused audio");
    yield* saveFilm(item, film, undefined);
    yield* ws.remove(missing);
    const doc = Option.getOrThrow(yield* liveComposition(item));
    const source = yield* frames(1);

    const [still] = yield* sceneStills(item, doc, [{ frame: 8 }]).pipe(
      Effect.provideService(GpuFrameExporter, {
        render: (job) => {
          expect(job.range).toEqual({ from: 8, until: 9 });

          return copyFrames(source)(job);
        },
      }),
    );

    const jpeg = yield* ws.regularFile(`${item.dir}/${still?.src}`);
    const pixel = yield* ws.abs("pixel.raw");
    yield* ffmpeg(["-i", jpeg, "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", pixel]);
    const [red] = yield* ws.peekBytes(pixel, 3);
    expect(red).toBeGreaterThan(220);
  }),
);
