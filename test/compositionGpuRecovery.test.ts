import { expect } from "bun:test";

import { Effect } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { defineVideo } from "../src/core/composition.ts";
import { CommandFailed } from "../src/core/errors.ts";
import { GpuFrameExporter, type GpuFrameJob } from "../src/core/gpuFrameExporter.ts";
import { createItem } from "../src/core/items.ts";
import { ffmpeg } from "../src/core/media.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { cut, live, publish } from "./compositionTimingSupport.ts";

const motion = (frames: number) =>
  cut(
    [
      {
        kind: "box",
        id: "moving",
        x: 20,
        toX: 140,
        y: 45,
        width: 20,
        height: 20,
        rotation: 45,
        color: "#ffffff",
      },
    ],
    frames,
  );

const oversized = "GPU segment exceeds the upload limit.";

const encoder = (profile: (start: number) => "baseline" | "high", limit = Infinity) => {
  const render = Effect.fnUntraced(
    function* ({ range, destination }: GpuFrameJob) {
      const count = range.until - range.from;

      if (count > limit) return yield* new CommandFailed({ message: oversized });
      const ws = yield* Workspace;
      yield* ffmpeg([
        "-f",
        "lavfi",
        "-i",
        "color=s=160x90:r=30",
        "-vf",
        `format=yuv420p,geq=lum='32+16*(${range.from}+N)':cb=128:cr=128`,
        "-frames:v",
        String(count),
        "-an",
        "-c:v",
        "libx264",
        "-profile:v",
        profile(range.from),
        "-bf",
        "0",
        yield* ws.abs(destination),
      ]);
    },
    Effect.mapError((error) => new CommandFailed({ message: error.message })),
  );

  const exporter = Effect.map(ChildProcessSpawner.ChildProcessSpawner, (spawner) => ({
    render: (job: GpuFrameJob) =>
      render(job).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)),
    compatibility: () => Effect.succeed("same-device"),
  }));

  return Effect.provideServiceEffect(GpuFrameExporter, exporter);
};

const indices = Effect.fnUntraced(function* (output: string) {
  const ws = yield* Workspace;
  const raw = yield* ws.abs("frames.raw");
  yield* ffmpeg([
    "-xerror",
    "-i",
    yield* ws.regularFile(output),
    "-vf",
    "extractplanes=y,crop=1:1",
    "-fps_mode",
    "passthrough",
    "-f",
    "rawvideo",
    raw,
  ]);

  return [...(yield* ws.peekBytes(raw, 64))].map((value) => Math.round((value - 32) / 16));
});

live("oversized GPU jobs split without dropping or repeating pictures, stopping at one frame", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Small uploads" });
    const result = yield* publish(item, motion(9)).pipe(encoder(() => "high", 3));
    expect(yield* indices(result.output)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);

    const ws = yield* Workspace;
    const other = yield* createItem({ title: "Too large" });
    const single = motion(1);
    const error = yield* Effect.flip(publish(other, single).pipe(encoder(() => "high", 0)));
    expect(error.message).toContain(oversized);
    expect(yield* ws.exists(`${other.dir}/${single.output}`)).toBeFalse();
  }),
);

live(
  "a stale GPU profile is refreshed, but persistent profile drift leaves the master intact",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Profile drift" });
      const ws = yield* Workspace;
      const first = motion(4);

      const append = (background: string) =>
        defineVideo({
          ...first,
          scenes: [...first.scenes, { id: "tail", frames: 5, background, layers: [] }],
        });

      yield* publish(item, first).pipe(encoder(() => "baseline"));
      const { output } = yield* publish(item, append("#333333")).pipe(encoder(() => "high"));

      const profile = yield* runChecked("ffprobe", [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=profile",
        "-of",
        "csv=p=0",
        yield* ws.regularFile(output),
      ]);

      expect(profile.trim()).toBe("High");
      expect(yield* indices(output)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);

      const before = yield* ws.digest(output);

      const error = yield* Effect.flip(
        publish(item, append("#666666")).pipe(
          encoder((start) => (start === 0 ? "high" : "baseline")),
        ),
      );

      expect(error.message).toContain("Incompatible GPU video formats");
      expect(yield* ws.digest(output)).toBe(before);
    }),
);
