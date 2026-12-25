import { Effect, Option, Predicate, Ref, Result } from "effect";

import { GPU_SEGMENT_TOO_LARGE } from "../gpuProtocol.ts";
import type { Composition, TimelineFrame } from "./composition.ts";
import type { Assets, Part } from "./compositionEncode.ts";
import { gpuPicture, pictureQueue, type Picture } from "./compositionGpuPlan.ts";
import { inspectGpuSegment } from "./compositionGpuSegment.ts";
import { materializeGpu, type Priority } from "./compositionScheduler.ts";
import { CommandFailed } from "./errors.ts";
import { renderGpuFrames } from "./gpuFrameExporter.ts";

interface GpuBatch {
  readonly film: Composition;
  readonly compatibility: string;
  readonly assets: Assets;
  readonly typeface: string;
  readonly dir: string;
  readonly priority: Priority;
}

// Remember which exact requests exceeded the cap. A hint only changes the cut;
// each child still needs its own verified cache entry.
const splitHints = Ref.makeUnsafe(new Set<string>());

const segment = Effect.fnUntraced(function* (
  batch: GpuBatch,
  { key, part }: Picture,
  refresh: boolean,
) {
  if ((yield* Ref.get(splitHints)).has(key)) return Option.none();
  const { film, assets, compatibility, dir, priority } = batch;
  const { shot, from, until } = part;
  const range = { from: shot.from + from, until: shot.from + until };

  const result = yield* materializeGpu(
    `${key}.mp4`,
    dir,
    priority,
    (destination) => renderGpuFrames({ film, range, assets, destination, compatibility }),
    (file) => inspectGpuSegment(film, until - from, file),
    refresh,
  ).pipe(Effect.result);

  if (Result.isSuccess(result)) return Option.some(result.success);

  if (
    !Predicate.isTagged(result.failure, "CommandFailed") ||
    result.failure.message !== GPU_SEGMENT_TOO_LARGE ||
    until - from === 1
  )
    return yield* result.failure;

  yield* Ref.update(splitHints, (keys) => {
    if (keys.size >= 4096) keys.clear();
    keys.add(key);

    return keys;
  });

  return Option.none();
});

const identify = (batch: GpuBatch, part: Part) =>
  gpuPicture(batch.film, part, batch.assets, batch.compatibility, batch.typeface);

const subdivide = Effect.fnUntraced(function* (
  batch: GpuBatch,
  plan: readonly Picture[],
  oversizedKey: string,
) {
  const next: Picture[] = [];

  for (const picture of plan) {
    if (picture.key !== oversizedKey) {
      next.push(picture);
      continue;
    }

    const { part } = picture;
    const middle = Math.floor((part.from + part.until) / 2);
    next.push(
      yield* identify(batch, { ...part, until: middle }),
      yield* identify(batch, { ...part, from: middle }),
    );
  }

  return next;
});

type Progress = (done: number) => Effect.Effect<void>;

const materializePlan = Effect.fnUntraced(function* (
  batch: GpuBatch,
  initial: readonly Picture[],
  focus: TimelineFrame | undefined,
  progress: Progress,
  refresh: boolean,
) {
  const current = yield* Ref.make(initial);
  const receipts = new Map<string, { fresh: boolean; format: string }>();
  const total = initial.reduce((n, { part }) => n + part.until - part.from, 0);

  while (true) {
    const plan = yield* Ref.get(current);
    const queue = pictureQueue(plan, focus);
    const pending = queue.filter(({ key }) => !receipts.has(key));
    const remaining = yield* Ref.make(pending.reduce((n, entry) => n + entry.count, 0));

    for (const entry of pending) {
      const result = yield* segment(batch, entry, refresh);

      if (Option.isNone(result)) {
        yield* Ref.set(current, yield* subdivide(batch, plan, entry.key));
        break;
      }

      receipts.set(entry.key, result.value);
      const left = yield* Ref.updateAndGet(remaining, (n) => n - entry.count);

      if (left > 0) yield* progress(total - left);
    }

    if ((yield* Ref.get(remaining)) > 0) continue;
    const formats = new Set([...receipts.values()].map((entry) => entry.format));

    const encoded = queue.reduce(
      (n, { key, part }) => n + (receipts.get(key)?.fresh === true ? part.until - part.from : 0),
      0,
    );

    return { plan, encoded, total, compatible: formats.size <= 1 };
  }
});

export const encodeGpuPictures = Effect.fn("composition.encodeGpuPictures")(function* (
  batch: GpuBatch,
  parts: readonly Part[],
  focus: TimelineFrame | undefined,
  progress: Progress,
) {
  const plan = yield* Effect.forEach(parts, (part) => identify(batch, part));
  const first = yield* materializePlan(batch, plan, focus, progress, false);
  const movie = focus !== undefined;

  const result =
    !movie || first.compatible
      ? first
      : yield* materializePlan(batch, first.plan, focus, () => Effect.void, true);

  if (movie && !result.compatible)
    return yield* new CommandFailed({
      message: "Incompatible GPU video formats after re-encoding. The previous file is safe.",
    });

  yield* progress(result.total);

  return { files: result.plan.map(({ key }) => `${key}.mp4`), encoded: result.encoded };
});
