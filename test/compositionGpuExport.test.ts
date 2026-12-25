import { expect } from "bun:test";

import { Deferred, Effect, Fiber, Option, Ref } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { defineVideo, type Composition, type FrameRange } from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { CACHE } from "../src/core/compositionScheduler.ts";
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

const gpu = (
  render: GpuFrameExporter["Service"]["render"],
  compatibility: Effect.Effect<string, CommandFailed> = Effect.succeed("device-A"),
) => {
  const exporter = { render, compatibility: () => compatibility };

  return Effect.provideService(GpuFrameExporter, exporter);
};

const frames = Effect.fnUntraced(function* (count: number, rate = "30", bFrames = false) {
  const ws = yield* Workspace;
  const file = `frames-${count}-${bFrames}.mp4`;
  yield* ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `color=c=red:s=160x90:r=${rate}`,
    "-frames:v",
    String(count),
    "-an",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-x264-params",
    bFrames ? "bframes=2:b-adapt=0" : "bframes=0",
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
    const source = yield* frames(12, "30000/1001");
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
      gpu(
        Effect.fnUntraced(function* (job: GpuFrameJob) {
          expect(job.range).toEqual(range);
          expect(job.film).toEqual(film);
          const pin = job.assets.get(model);
          expect(pin?.path).toStartWith(ws.root);
          expect(pin?.path).not.toBe(original);
          yield* copyFrames(source)(job);
        }),
      ),
    );

    expect(yield* videoHash(result.output)).toBe(yield* videoHash(source));
    const pcm = yield* ws.abs("sound.raw");
    yield* ffmpeg(["-i", yield* ws.abs(result.output), "-vn", "-ac", "1", "-f", "s16le", pcm]);
    const bytes = yield* ws.peekBytes(pcm, 4096);
    expect(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2).some(loud)).toBeTrue();

    const whole = yield* Effect.flip(render().pipe(gpu(copyFrames(source))));

    expect(whole.message).toContain("missing.mp4");
    yield* ws.writeText(
      `${item.dir}/${model}`,
      '{"asset":{"version":"2.0"},"buffers":[{"byteLength":4,"uri":"cube.bin"}]}',
    );

    const invalid = yield* Effect.flip(render(range).pipe(gpu(copyFrames(source))));

    expect(invalid.message).toContain("self-contained");
  }),
);

live("a published GPU film never masks a missing, failed or short render with a cache hit", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Keep master" });
    const ws = yield* Workspace;
    const source = yield* frames(12);

    const result = yield* publish(item, gpuFilm()).pipe(gpu(copyFrames(source)));

    const digest = yield* ws.digest(result.output);
    const doc = Option.getOrThrow(yield* liveComposition(item));
    const plan = yield* exportPlan(item, doc.revision);
    const failure = Effect.flip(exportComposition(item, plan, () => Effect.void));
    expect((yield* failure).message).toContain("Cutfac Desktop");

    const failed = yield* failure.pipe(
      gpu(
        () => Effect.fail(new CommandFailed({ message: "GPU unavailable" })),
        Effect.succeed("device-B"),
      ),
    );

    expect(failed.message).toContain("GPU unavailable");

    const short = yield* failure.pipe(
      gpu(copyFrames(yield* frames(2)), Effect.succeed("device-B")),
    );

    expect(short.message).toContain("Export mismatch");

    const unavailable = yield* failure.pipe(
      Effect.provideService(GpuFrameExporter, {
        compatibility: (film) => {
          expect(film).toEqual(doc.film);

          return Effect.fail(new CommandFailed({ message: "GPU offline" }));
        },
        render: () => Effect.die("Render must not run after failed preflight"),
      }),
    );

    expect(unavailable.message).toContain("GPU offline");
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
      gpu(
        Effect.fnUntraced(function* ({ destination }: GpuFrameJob) {
          yield* ws.writeText(destination, "partial").pipe(Effect.orDie);
          yield* Deferred.succeed(started, destination);

          return yield* Effect.never;
        }),
      ),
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
      gpu((job) => {
        expect(job.range).toEqual({ from: 8, until: 9 });

        return copyFrames(source)(job);
      }),
    );

    const jpeg = yield* ws.regularFile(`${item.dir}/${still?.src}`);
    const pixel = yield* ws.abs("pixel.raw");
    yield* ffmpeg(["-i", jpeg, "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", pixel]);
    const [red] = yield* ws.peekBytes(pixel, 3);
    expect(red).toBeGreaterThan(220);
    const silent = defineVideo({ ...base, scenes: film.scenes });

    const selection = yield* publish(item, silent, { from: 8, until: 9 }).pipe(
      gpu(copyFrames(source)),
    );

    expect(selection.reused).toBe(1);
  }),
);

const recordExports = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "GPU intervals" });
  const ws = yield* Workspace;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const run = Effect.fnUntraced(function* (film: Composition, selection?: FrameRange) {
    const jobs = yield* Ref.make<readonly FrameRange[]>([]);

    const render = Effect.fnUntraced(
      function* (job: GpuFrameJob) {
        expect(job.film).toEqual(film);
        yield* Ref.update(jobs, (ranges) => [...ranges, job.range]);
        yield* ffmpeg([
          "-f",
          "lavfi",
          "-i",
          "color=c=blue:s=160x90:r=30",
          "-frames:v",
          String(job.range.until - job.range.from),
          "-an",
          "-c:v",
          "libx264",
          "-bf",
          "0",
          "-pix_fmt",
          "yuv420p",
          yield* ws.abs(job.destination),
        ]).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      },
      Effect.mapError((error) => new CommandFailed({ message: error.message })),
    );

    yield* publish(item, film, selection).pipe(gpu(render));

    return (yield* Ref.get(jobs)).toSorted((a, b) => a.from - b.from);
  });

  return { item, run };
});

live("GPU jobs keep legacy clip cuts, effects, visible edges and the three-second limit", () =>
  Effect.gen(function* () {
    const { item, run } = yield* recordExports();
    const ws = yield* Workspace;
    yield* ws.copy(yield* frames(24), `${item.dir}/take.mp4`);

    const first = {
      id: "first",
      frames: 12,
      background: "#000000",
      layers: [],
      video: { src: "take.mp4" },
      clip: { id: "take", from: 0, until: 12 },
    };

    const second = {
      ...first,
      id: "second",
      video: { src: "take.mp4", offset: 12 },
      clip: { id: "take", from: 12, until: 24 },
      grade: { exposure: 1 },
    };

    const panel = {
      kind: "box",
      id: "panel",
      x: 80,
      y: 45,
      width: 40,
      height: 40,
      color: "#ffffff",
      rotation: 30,
    } as const;

    const tail = cut(
      [
        { ...panel, from: 96, until: 104 },
        { ...panel, id: "hidden", opacity: 0, from: 4, until: 6 },
      ],
      110,
    );

    const film = defineVideo({ ...tail, scenes: [first, second, ...tail.scenes] });
    expect(yield* run(film, { from: 3, until: 132 })).toEqual([
      { from: 3, until: 12 },
      { from: 12, until: 24 },
      { from: 24, until: 114 },
      { from: 114, until: 120 },
      { from: 120, until: 128 },
      { from: 128, until: 132 },
    ]);

    const graded = defineVideo({
      ...film,
      scenes: [first, { ...second, grade: { exposure: 2 } }, ...tail.scenes],
    });

    expect(yield* run(graded, { from: 3, until: 132 })).toEqual([{ from: 12, until: 24 }]);
  }),
);

const model = (id: string, src: string, origin: number) =>
  cut(
    [
      {
        kind: "scene3d",
        id,
        x: 80,
        y: 45,
        width: 160,
        height: 90,
        motion: { from: origin, until: 12 },
        from: 4,
        camera: { fov: 45, position: [0, 0, 5], target: [0, 0, 0] },
        objects: [{ id, kind: "glb", src }],
      },
    ],
    12,
  );

live(
  "reordered, renamed shots reuse pinned pictures but GLB playback keeps its placement origin",
  () =>
    Effect.gen(function* () {
      const { item, run } = yield* recordExports();
      const ws = yield* Workspace;
      yield* ws.writeText(
        `${item.dir}/cube.gltf`,
        '{"asset":{"version":"2.0"},"scenes":[{"nodes":[]}]}',
      );
      yield* ws.copy(`${item.dir}/cube.gltf`, `${item.dir}/alias.gltf`);
      yield* ws.copy(yield* frames(12), `${item.dir}/take.mp4`);
      yield* ws.copy(`${item.dir}/take.mp4`, `${item.dir}/alias.mp4`);

      const take = {
        id: "take",
        frames: 12,
        background: "#000000",
        layers: [],
        video: { src: "take.mp4" },
      };

      const base = model("original", "cube.gltf", 0);
      yield* run(defineVideo({ ...base, scenes: [take, ...base.scenes] }));

      const moved = (origin: number) =>
        defineVideo({
          ...base,
          scenes: [
            ...model("renamed", "alias.gltf", origin).scenes.map((s) => ({ ...s, id: "moved" })),
            { ...take, id: "newtake", video: { src: "alias.mp4", volume: 0 } },
          ],
        });

      expect(yield* run(moved(0))).toEqual([]);
      expect(yield* run(moved(2))).toEqual([{ from: 4, until: 12 }]);
    }),
);

live("GPU export repairs a matching-digest B-frame segment and refuses a fresh one", () =>
  Effect.gen(function* () {
    const { run } = yield* recordExports();
    const ws = yield* Workspace;
    const film = gpuFilm();
    yield* run(film);
    const bad = yield* frames(12, "30", true);
    const saved = (yield* ws.list(CACHE)).find((entry) => entry.name.endsWith(".mp4"));
    expect(saved).toBeDefined();
    const path = `${CACHE}/${saved?.name}`;
    yield* ws.remove(path);
    yield* ws.copy(bad, path);
    yield* ws.writeText(`${path}.sha256`, yield* ws.digest(path));
    expect(yield* run(film)).toEqual([{ from: 0, until: 12 }]);
    expect(yield* run(film)).toEqual([]);
    const other = yield* createItem({ title: "Bad encoder" });

    const failure = yield* Effect.flip(
      publish(other, film).pipe(gpu(copyFrames(bad), Effect.succeed("device-B"))),
    );

    expect(failure.message).toContain("Export mismatch");
    expect(yield* ws.exists(`${other.dir}/${film.output}`)).toBeFalse();
  }),
);
