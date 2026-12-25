import { Context, Effect, Option } from "effect";

import type { Composition, FrameRange } from "./composition.ts";
import type { Assets } from "./compositionEncode.ts";
import { CommandFailed } from "./errors.ts";
import type { Workspace } from "./workspace.ts";

export interface GpuFrameJob {
  readonly film: Composition;
  readonly compatibility: string;
  readonly range: FrameRange;
  readonly assets: Assets;
  readonly destination: string;
}

export class GpuFrameExporter extends Context.Service<
  GpuFrameExporter,
  {
    readonly compatibility: (film: Composition) => Effect.Effect<string, CommandFailed>;
    readonly render: (job: GpuFrameJob) => Effect.Effect<void, CommandFailed, Workspace>;
  }
>()("cutfac/GpuFrameExporter") {}

export const GPU_RENDERER_UNAVAILABLE =
  "This film requires GPU rendering. Open the workspace in Cutfac Desktop and export there.";

const requiredExporter = Effect.gen(function* () {
  const exporter = yield* Effect.serviceOption(GpuFrameExporter);

  if (Option.isNone(exporter))
    return yield* new CommandFailed({
      message: GPU_RENDERER_UNAVAILABLE,
    });

  return exporter.value;
});

export const gpuCompatibility = Effect.fn("composition.gpuCompatibility")(function* (
  film: Composition,
) {
  const exporter = yield* requiredExporter;

  return yield* exporter.compatibility(film);
});

export const renderGpuFrames = Effect.fn("composition.renderGpuFrames")(function* (
  job: GpuFrameJob,
) {
  const exporter = yield* requiredExporter;
  yield* exporter.render(job);
});
