import { Effect, Option, Predicate, Schema } from "effect";

import {
  type Composition,
  FrameIndex,
  FrameRange,
  type TimelineFrame,
  afterFrames,
  type LiveComposition,
  secondsAt,
  sourceAt,
  sources,
  totalFrames,
  timeline,
  usesGpuFeatures,
} from "./composition.ts";
import { encodeParts, engineVersion, splitRange, type Report } from "./compositionCache.ts";
import { assembleParts, type Assets } from "./compositionEncode.ts";
import { verifyGpuClock } from "./compositionGpuProbe.ts";
import { recordPublished, retainMaster } from "./compositionHistory.ts";
import { currentRevision, isModelSource, pinSource } from "./compositionRevision.ts";
import type { Priority } from "./compositionScheduler.ts";
import { probeSource } from "./compositionSource.ts";
import {
  assertOutput,
  encodeFilm,
  liveComposition,
  publishFilm,
  withFilmLock,
} from "./compositionStore.ts";
import { newUuid, sha256 } from "./crypto.ts";
import { CommandFailed, Conflict, InvalidRequest, StaleRevision } from "./errors.ts";
import { getItem, type Item } from "./itemRead.ts";
import { NO_REVISION, ownerOf } from "./itemRevision.ts";
import { parseProbe, probeStreams } from "./media.ts";
import { isPlanning } from "./planningResult.ts";
import { commitRender, type ExportOutcome, type RenderCheck } from "./renderCommit.ts";
import { checkStop } from "./renderState.ts";
import { Workspace } from "./workspace.ts";
import { STATE_DIR } from "./workspaceRoot.ts";

export interface ExportPlan {
  readonly revision: string;
  readonly output: string;
  readonly owner?: string;
  readonly focus?: TimelineFrame | undefined;
  readonly range?: FrameRange | undefined;
  readonly download?: LiveComposition;
  readonly record?: boolean | undefined;
}

export const recordExport = (item: Item, output: string) =>
  !item.doc.feedback.some(
    (f) => !isPlanning(f) && f.status === "open" && (f.media === undefined || f.media === output),
  );

interface ExportControl {
  readonly check: RenderCheck;
  readonly receipt: boolean;
  /** Called once, together with publishing the output or deciding it already is. */
  readonly commit: (outcome: ExportOutcome) => Effect.Effect<void>;
}

export const exportPlan = Effect.fn("composition.plan")(function* (
  item: Item,
  revision: string,
  range?: FrameRange,
  focus?: TimelineFrame,
) {
  const current = yield* liveComposition(item);

  if (Option.isNone(current))
    return yield* new InvalidRequest({ message: "Save composition.json first." });
  const { film } = current.value;

  if (revision !== current.value.revision)
    return yield* new StaleRevision({
      message: "Read the latest composition before rendering.",
      part: "film",
      current: current.value.revision,
    });

  const frames = totalFrames(film);

  if (range !== undefined && (!Schema.is(FrameRange)(range) || range.until > frames))
    return yield* new InvalidRequest({ message: "Range is outside the video." });

  if (focus !== undefined && (!Schema.is(FrameIndex)(focus) || focus >= frames))
    return yield* new InvalidRequest({ message: "Focus is outside the video." });

  const output =
    range === undefined
      ? film.output
      : `review/ranges/${revision}-${range.from}-${range.until}.mp4`;

  return { revision, range, focus, output, owner: ownerOf(item), gpu: usesGpuFeatures(film) };
});

export const inspect = Effect.fnUntraced(function* (
  item: Item,
  film: Composition,
  versions: LiveComposition["assets"],
  names: readonly string[] = sources(film),
) {
  const entries = yield* Effect.forEach(
    names,
    (src) =>
      Effect.gen(function* () {
        const { path, digest } = yield* pinSource(item, src, versions[src]);

        if (isModelSource(src))
          return [src, { path, digest, audio: false, duration: 0, start: 0 }] as const;

        const info = yield* probeSource(path, digest);

        if (info.width * info.height > 8192 * 8192)
          return yield* new InvalidRequest({ message: `Use a smaller source for ${src}` });
        const videos = film.scenes.flatMap((s) => (s.video?.src === src ? [s.video] : []));

        if (
          videos.some(
            (v) => info.width === 0 || secondsAt(film.fps, sourceAt(v, 0)) >= info.duration,
          )
        ) {
          return yield* new InvalidRequest({
            message: `Check the video and its offset for ${src}`,
          });
        }

        if (
          !info.hasAudio &&
          (film.music?.src === src || film.scenes.some((s) => s.audio?.src === src))
        ) {
          return yield* new InvalidRequest({ message: `No audio track in ${src}` });
        }

        return [
          src,
          { path, digest, audio: info.hasAudio, duration: info.end, start: info.start },
        ] as const;
      }),
    { concurrency: 3 },
  );

  return new Map(entries);
});

export const verifyCompositionMedia = Effect.fnUntraced(function* (
  film: Composition,
  frames: number,
  file: string,
) {
  const ws = yield* Workspace;
  const path = yield* ws.regularFile(file);
  const output = yield* probeStreams(path);
  const info = parseProbe(output);
  const picture = output.streams?.find((s) => s.codec_type === "video");
  const audio = output.streams?.find((s) => s.codec_type === "audio");
  const expected = secondsAt(film.fps, frames);
  const gpu = usesGpuFeatures(film);
  // Both ends of the range round independently to a sample, then ffprobe rounds to µs.
  const audioTolerance = gpu ? 1.1 / 48000 : Math.max(0.001, secondsAt(film.fps, 1));

  if (
    info.width !== film.width ||
    info.height !== film.height ||
    info.videoCodec !== "h264" ||
    info.audioCodec !== "aac" ||
    Number(picture?.nb_frames) !== frames ||
    Math.abs(Number(picture?.duration ?? 0) - expected) > 0.0001 ||
    Math.abs(Number(audio?.duration ?? 0) - expected) > audioTolerance ||
    (gpu &&
      (output.streams?.length !== 2 ||
        picture?.pix_fmt !== "yuv420p" ||
        picture.time_base !== `1/${film.fps.num}` ||
        audio?.time_base !== "1/48000" ||
        info.videoStart !== 0 ||
        info.audioStart !== 0))
  ) {
    return yield* new CommandFailed({
      message: `Export mismatch: expected ${frames} frames (${expected}s), found ${picture?.nb_frames} frames (${picture?.duration}s video, ${audio?.duration}s audio). The previous file is safe.`,
    });
  }

  if (gpu) yield* verifyGpuClock(path, frames, film.fps.den);
});

const checkRevision = Effect.fnUntraced(function* (
  item: Item,
  doc: LiveComposition,
  assets: Assets,
) {
  const ws = yield* Workspace;
  yield* Effect.forEach(
    [...assets],
    ([src, asset]) =>
      Effect.gen(function* () {
        if ((yield* ws.digest(`${item.dir}/${src}`)) !== asset.digest)
          return yield* new Conflict({
            message: `${src} changed during the export. Render again.`,
          });
      }),
    { concurrency: 3, discard: true },
  );
  const now = yield* currentRevision(item);

  if (!Option.exists(now, (n) => n.revision === doc.revision))
    return yield* new StaleRevision({
      message: "The composition changed during the export. Render its latest revision.",
      part: "film",
      current: Option.match(now, { onNone: () => NO_REVISION, onSome: (n) => n.revision }),
    });
});

const sameStamp = Schema.toEquivalence(
  Schema.Struct({ size: Schema.Finite, mtime: Schema.Finite, digest: Schema.String }),
);

const prepareRange = Effect.fn("composition.prepareRange")(function* (
  item: Item,
  doc: LiveComposition,
  range: FrameRange,
  focus: TimelineFrame,
  report: Report,
  priority: Priority = "selection",
) {
  const ws = yield* Workspace;
  const { film } = doc;
  const key = yield* newUuid;
  const dir = `${STATE_DIR}/segments/.${key}`;
  yield* Effect.acquireRelease(ws.safeDirectory(dir), () => Effect.ignore(ws.remove(dir)));
  const parts = splitRange(timeline(film), range);

  const [assets, engine] = yield* Effect.all(
    [inspect(item, { ...film, scenes: parts.map((p) => p.shot.scene) }, doc.assets), engineVersion],
    { concurrency: 2 },
  );

  const { files, audio, encoded, mixed } = yield* encodeParts(
    film,
    range,
    parts,
    assets,
    dir,
    focus,
    report,
    priority,
    engine,
  );

  const content = Object.fromEntries([...assets].map(([name, source]) => [name, source.digest]));

  const identity = yield* sha256(
    (yield* encodeFilm(film).pipe(Effect.orDie)) + Object.values(content).join(""),
  );

  const frames = range.until - range.from;
  const signature = yield* sha256([identity, audio, ...files].join("/"));

  const assemble = Effect.gen(function* () {
    const file = yield* assembleParts(film, identity, audio, files, dir);
    yield* verifyCompositionMedia(film, frames, file);

    return { file, digest: yield* ws.digest(file) };
  });

  return { assemble, signature, frames, encoded, mixed, assets, content };
});

export const renderRange = Effect.fn("composition.renderRange")(function* (
  item: Item,
  doc: LiveComposition,
  range: FrameRange,
  focus: TimelineFrame,
  report: Report,
) {
  const prepared = yield* prepareRange(item, doc, range, focus, report);

  return yield* prepared.assemble;
});

export const exportComposition = Effect.fn("composition.export")(
  function* (item: Item, plan: ExportPlan, report: Report, control?: ExportControl) {
    const ws = yield* Workspace;
    const check = control?.check ?? checkStop(item.id);
    const receipt = control?.receipt === true;

    if (plan.owner !== undefined && ownerOf(item) !== plan.owner)
      return yield* new Conflict({ message: "This video was replaced. Read it again." });

    const snapshot =
      plan.download === undefined ? yield* liveComposition(item) : Option.some(plan.download);

    if (Option.isNone(snapshot) || snapshot.value.revision !== plan.revision)
      return yield* new StaleRevision({
        message: "The composition changed. Read it again before exporting.",
        part: "film",
        current: Option.match(snapshot, { onNone: () => NO_REVISION, onSome: (d) => d.revision }),
      });
    const doc = snapshot.value;
    const { film } = doc;
    const range = plan.range ?? { from: 0, until: afterFrames(0, totalFrames(film)) };
    const whole = plan.range === undefined;

    const expected = whole
      ? film.output
      : `review/ranges/${plan.revision}-${range.from}-${range.until}.mp4`;

    if (
      plan.output !== expected ||
      !Schema.is(FrameRange)(range) ||
      range.until > totalFrames(film) ||
      (receipt &&
        plan.focus !== undefined &&
        (!Schema.is(FrameIndex)(plan.focus) || plan.focus >= totalFrames(film)))
    ) {
      return yield* new InvalidRequest({ message: "Check the export name and range." });
    }

    const before = whole ? yield* assertOutput(item, film) : Option.none();

    const { assets, content, frames, encoded, mixed, assemble, signature } = yield* prepareRange(
      item,
      doc,
      range,
      plan.focus ?? range.from,
      report,
      whole ? "export" : "selection",
    );

    const same =
      whole &&
      doc.published &&
      encoded === 0 &&
      !mixed &&
      Option.exists(before, (previous) => previous.plan === signature);

    const built = same ? Option.none() : Option.some(yield* assemble);
    const dest = `${item.dir}/${expected}`;

    if (!whole) yield* ws.safeDirectory(`${item.dir}/review/ranges`);
    const track = whole && plan.record === true;

    const commit = (delivery: ExportOutcome["delivered"]) =>
      control === undefined
        ? Effect.void
        : control.commit({ encoded, reused: frames - encoded, mixed, delivered: delivery });

    const delivered = yield* withFilmLock(
      item,
      Effect.gen(function* () {
        const lockedWs = yield* Workspace;

        yield* check;

        const result = Option.orElse(built, () =>
          Option.map(before, ({ digest }) => ({ digest, file: dest })),
        );

        const copy = plan.download !== undefined && whole ? result : Option.none();

        if (Option.isSome(copy)) {
          const { file, digest } = copy.value;
          const pinned = yield* retainMaster(item, file, digest);

          if (
            !Option.exists(
              yield* currentRevision(item),
              (current) => current.revision === doc.revision,
            )
          ) {
            const kept = Option.some({ digest, output: pinned });
            yield* commit(kept);

            return kept;
          }
        }

        if (whole && !Option.makeEquivalence(sameStamp)(before, yield* assertOutput(item, film))) {
          return yield* new Conflict({
            message: "The video changed during the export. The newer file is safe.",
          });
        }

        const { file, digest } = Option.getOrThrow(result);

        const validate = Effect.fnUntraced(function* (checkedFile: string) {
          yield* checkRevision(item, doc, assets);

          if (receipt) {
            const current = yield* getItem(item.id);

            if (ownerOf(current) !== ownerOf(item))
              return yield* new Conflict({ message: "This video was replaced. Read it again." });

            if ((yield* lockedWs.digest(checkedFile)) !== digest)
              return yield* new Conflict({ message: "The rendered video changed. Render again." });

            if (whole && checkedFile !== dest) {
              const replaced = Option.isNone(before)
                ? yield* lockedWs.exists(dest)
                : (yield* lockedWs.digest(dest)) !== before.value.digest;

              if (replaced)
                return yield* new Conflict({ message: "The video changed during the export." });
            }
          }

          yield* check;
        });

        const delivery: ExportOutcome["delivered"] =
          receipt || Option.isSome(copy)
            ? Option.some({ digest, output: expected })
            : Option.none();

        const moves =
          Option.isSome(built) &&
          (!doc.published ||
            !Option.exists(before, (s) => s.digest === digest && s.plan === signature));

        if (!whole) {
          yield* commitRender(validate(file), lockedWs.publish(file, dest), commit(delivery));
        } else if (moves) {
          yield* validate(file);
          yield* publishFilm(
            item,
            doc,
            digest,
            content,
            file,
            signature,
            receipt ? validate(file) : check,
            commit(delivery),
          );
        } else {
          yield* commitRender(validate(file), Effect.void, commit(delivery));
        }

        // A board download joining this job resolves a digest through its immutable copy.
        if (receipt && whole)
          yield* retainMaster(item, dest, digest).pipe(
            Effect.catch((error) =>
              report(`MP4 saved. Could not keep a copy for downloads: ${error.message}`),
            ),
            Effect.uninterruptible,
          );

        if (track)
          yield* Effect.gen(function* () {
            if (!receipt || recordExport(yield* getItem(item.id), expected))
              yield* recordPublished(item, doc);
          }).pipe(
            Effect.catch((error) =>
              report(`MP4 saved. Could not add it to history: ${error.message}`),
            ),
            Effect.uninterruptible,
          );

        return delivery;
      }),
    );

    yield* report(`Encoded ${frames}/${frames}`);

    return { frames, encoded, reused: frames - encoded, mixed, output: dest, delivered };
  },
  Effect.scoped,
  Effect.mapError((error) =>
    Predicate.isTagged(error, "ExportStopped")
      ? error
      : new CommandFailed({ message: error.message }),
  ),
);
