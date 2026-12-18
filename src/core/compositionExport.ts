import { Effect, Option, Predicate, Ref, Schema } from "effect";

import {
  type Composition,
  type FrameRange,
  type TimelineFrame,
  afterFrames,
  type LiveComposition,
  secondsAt,
  sourceAt,
  sources,
  totalFrames,
  timeline,
} from "./composition.ts";
import { encodeParts, engineVersion, splitRange, type Report } from "./compositionCache.ts";
import { assembleParts, mediaOptions, type Assets } from "./compositionEncode.ts";
import { recordPublished, retainMaster } from "./compositionHistory.ts";
import { currentRevision, pinSource } from "./compositionRevision.ts";
import type { Priority } from "./compositionScheduler.ts";
import {
  assertOutput,
  encodeFilm,
  liveComposition,
  publishFilm,
  withFilmLock,
} from "./compositionStore.ts";
import { newUuid, sha256 } from "./crypto.ts";
import { CommandFailed, Conflict, InvalidRequest } from "./errors.ts";
import { type Item } from "./items.ts";
import { parseProbe, probeStreams, type MediaProbe } from "./media.ts";
import { stopPath } from "./renderState.ts";
import { Workspace } from "./workspace.ts";
import { STATE_DIR } from "./workspaceRoot.ts";

class ExportStopped extends Schema.TaggedError<ExportStopped>()("ExportStopped", {}) {}

export interface ExportPlan {
  readonly revision: string;
  readonly output: string;
  readonly focus?: TimelineFrame | undefined;
  readonly range?: FrameRange | undefined;
  readonly download?: LiveComposition;
  readonly record?: boolean | undefined;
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
    return yield* new Conflict({ message: "Read the latest composition before rendering." });

  if (range !== undefined && range.until > totalFrames(film))
    return yield* new InvalidRequest({ message: "Range is outside the video." });

  const output =
    range === undefined
      ? film.output
      : `review/ranges/${revision}-${range.from}-${range.until}.mp4`;

  return { revision, range, focus, output };
});

const probes = Ref.makeUnsafe(new Map<string, MediaProbe & { end: number; start: number }>());

const probeSource = Effect.fn("composition.probeSource")(function* (path: string, digest: string) {
  const known = (yield* Ref.get(probes)).get(digest);

  if (known !== undefined) return known;
  const streams = yield* probeStreams(path, mediaOptions);
  const info = parseProbe(streams);
  const picture = streams.streams?.find((s) => s.codec_type === "video");
  const origin = Number(streams.format?.start_time);
  const start = Math.max(0, (info.videoStart ?? 0) - (Number.isFinite(origin) ? origin : 0));
  const duration = Number(picture?.duration);
  const end = Number.isFinite(duration) && duration > 0 ? start + duration : info.duration;
  const result = { ...info, start, end };
  yield* Ref.update(probes, (entries) => {
    if (entries.size >= 512) entries.clear();
    entries.set(digest, result);

    return entries;
  });

  return result;
});

const inspect = Effect.fnUntraced(function* (
  item: Item,
  film: Composition,
  versions: LiveComposition["assets"],
) {
  const entries = yield* Effect.forEach(
    sources(film),
    (src) =>
      Effect.gen(function* () {
        const { path, digest } = yield* pinSource(item, src, versions[src]);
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
  const output = yield* probeStreams(yield* ws.regularFile(file));
  const info = parseProbe(output);
  const picture = output.streams?.find((s) => s.codec_type === "video");
  const audio = output.streams?.find((s) => s.codec_type === "audio");
  const expected = secondsAt(film.fps, frames);

  if (
    info.width !== film.width ||
    info.height !== film.height ||
    info.videoCodec !== "h264" ||
    info.audioCodec !== "aac" ||
    Number(picture?.nb_frames) !== frames ||
    Math.abs(Number(picture?.duration ?? 0) - expected) > 0.0001 ||
    Math.abs(Number(audio?.duration ?? 0) - expected) > Math.max(0.001, secondsAt(film.fps, 1))
  ) {
    return yield* new CommandFailed({
      message: `Export mismatch: expected ${frames} frames (${expected}s), found ${picture?.nb_frames} frames (${picture?.duration}s video, ${audio?.duration}s audio). The previous file is safe.`,
    });
  }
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
    return yield* new Conflict({
      message: "The composition changed during the export. Render its latest revision.",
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
  function* (item: Item, plan: ExportPlan, report: Report) {
    const ws = yield* Workspace;

    const snapshot =
      plan.download === undefined ? yield* liveComposition(item) : Option.some(plan.download);

    if (Option.isNone(snapshot) || snapshot.value.revision !== plan.revision)
      return yield* new Conflict({
        message: "The composition changed. Read it again before exporting.",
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
      range.from < 0 ||
      range.from >= range.until ||
      range.until > totalFrames(film)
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

    const delivered = yield* withFilmLock(
      item,
      Effect.gen(function* () {
        if (yield* ws.exists(stopPath(item.id))) return yield* new ExportStopped();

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
          )
            return Option.some({ digest, output: pinned });
        }

        yield* checkRevision(item, doc, assets);

        if (yield* ws.exists(stopPath(item.id))) return yield* new ExportStopped();

        if (!whole) {
          yield* ws.publish(Option.getOrThrow(built).file, dest);

          return Option.none<{ digest: string; output: string }>();
        }

        if (!Option.makeEquivalence(sameStamp)(before, yield* assertOutput(item, film))) {
          return yield* new Conflict({
            message: "The video changed during the export. The newer file is safe.",
          });
        }

        if (Option.isSome(built)) {
          const { file, digest } = built.value;

          if (
            !doc.published ||
            !Option.exists(before, (s) => s.digest === digest && s.plan === signature)
          )
            yield* publishFilm(item, doc, digest, content, file, signature);
        }

        if (track)
          yield* recordPublished(item, doc).pipe(
            Effect.catch((error) =>
              report(`MP4 saved. Could not add it to history: ${error.message}`),
            ),
            Effect.uninterruptible,
          );

        return Option.map(copy, ({ digest }) => ({ digest, output: expected }));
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
