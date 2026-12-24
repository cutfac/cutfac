import { Config, Effect, Ref, Schema } from "effect";

import { fontDigest } from "./caption.ts";
import {
  activeLayers,
  relativeLayer,
  sourceAt,
  timeline,
  usesGpuFeatures,
  type Composition,
  type FrameRange,
  type TimelineFrame,
  type Shot,
} from "./composition.ts";
import { soundtrack, encodeAudio } from "./compositionAudio.ts";
import {
  ENCODE_REVISION,
  type Assets,
  type Part,
  encodePart,
  filterThreads,
} from "./compositionEncode.ts";
import { materialize, CACHE, type Priority } from "./compositionScheduler.ts";
import { sha256 } from "./crypto.ts";
import { CommandFailed } from "./errors.ts";
import { renderGpuFrames } from "./gpuFrameExporter.ts";
import { canonicalJson } from "./json.ts";
import { runChecked } from "./process.ts";
import { Workspace } from "./workspace.ts";

const budget = Config.Number("CUTFAC_CACHE_MIB").pipe(Effect.orElseSucceed(() => 1024));

const trimCache = Effect.fnUntraced(function* (used: ReadonlySet<string>) {
  const ws = yield* Workspace;
  const limit = Math.max(0, yield* budget) * 1024 * 1024;

  const entries = (yield* ws.list(CACHE)).filter(
    (entry) => !entry.dir && /^[a-f0-9]{64}\.(mp4|m4a)$/.test(entry.name),
  );

  const weight = (name: string) => Number(used.has(name));
  entries.sort((a, b) => weight(b.name) - weight(a.name) || b.mtime - a.mtime);
  let bytes = 0;

  for (const entry of entries) {
    bytes += entry.size;

    if (bytes > limit) {
      const dest = `${CACHE}/${entry.name}`;
      yield* ws.remove(dest);
      yield* ws.remove(dest + ".sha256");
    }
  }
});

export function splitRange(shots: readonly Shot[], range: FrameRange) {
  return shots.flatMap((shot): Part[] => {
    const from = Math.max(0, range.from - shot.from);
    const until = Math.min(shot.scene.frames, range.until - shot.from);

    if (from >= until) return [];
    const scene = shot.scene;

    const layers = activeLayers(scene, from, until);

    return [{ shot: { ...shot, scene: { ...scene, layers } }, from, until }];
  });
}

function joinPictures(left: Part, right: Part): Part | undefined {
  const a = left.shot.scene;
  const b = right.shot.scene;

  if (
    a.clip === undefined ||
    b.clip === undefined ||
    a.clip.id !== b.clip.id ||
    a.clip.until !== b.clip.from ||
    left.until < a.frames ||
    right.from !== 0 ||
    a.layers.length !== 0 ||
    b.layers.length !== 0 ||
    a.fadeOut !== undefined ||
    b.fadeIn !== undefined ||
    b.fadeOut !== undefined ||
    a.background !== b.background ||
    a.video === undefined ||
    b.video === undefined ||
    a.video.src !== b.video.src ||
    (a.video.speed ?? 1) !== (b.video.speed ?? 1) ||
    Math.abs(sourceAt(a.video, a.frames) - sourceAt(b.video, 0)) > 1e-7
  )
    return;
  const scene = { ...a, frames: a.frames + b.frames, clip: { ...a.clip, until: b.clip.until } };

  return {
    shot: { from: left.shot.from, until: right.shot.until, scene },
    from: left.from,
    until: a.frames + right.until,
  };
}

function pictureParts(film: Composition, input: readonly Part[]) {
  const parts: Part[] = [];

  for (const part of input) {
    const previous = parts.at(-1);
    const joined = previous !== undefined ? joinPictures(previous, part) : undefined;

    if (joined !== undefined) parts[parts.length - 1] = joined;
    else parts.push(part);
  }

  const fps = film.fps.num / film.fps.den;
  const step = Math.round(3 * fps);
  const normalLoad = film.width * film.height * fps <= 1920 * 1080 * 30;

  return parts.flatMap((part) => {
    const { shot, until } = part;
    const { scene } = shot;

    const wholeShot =
      normalLoad &&
      parts.length > 1 &&
      scene.clip === undefined &&
      scene.video !== undefined &&
      scene.frames <= step * 2 &&
      scene.layers.every(
        (layer) => (layer.from ?? 0) === 0 && (layer.until ?? scene.frames) === scene.frames,
      );

    if (until - part.from <= step || wholeShot) return [part];
    const sparse = normalLoad && scene.frames >= step * 6 && scene.video !== undefined;
    const span = sparse ? 2 * step : step;
    const clip = scene.clip;

    const origin =
      clip === undefined ? 0 : Math.round((clip.from * scene.frames) / (clip.until - clip.from));

    const pieces: Part[] = [];

    const append = (from: number, end: number) => {
      const layers = activeLayers(scene, from, end);
      pieces.push({ from, until: end, shot: { ...shot, scene: { ...scene, layers } } });
    };

    for (let offset = part.from; offset < until;) {
      const start = Math.floor((offset + origin) / span) * span - origin;
      const end = Math.min(until, start + span);

      if (sparse) {
        const min = Math.max(1, Math.round(fps / 3));
        const edges = new Set<number>();

        for (const layer of scene.layers) {
          if (layer.kind !== "text" || layer.opacity === 0) continue;

          const a = layer.from ?? 0,
            b = layer.until ?? scene.frames;

          if (a >= end || b <= offset) continue;

          for (const edge of [a, b]) if (edge >= offset + min && edge <= end - min) edges.add(edge);
        }

        const sorted = [...edges].toSorted((a, b) => a - b);
        const middle = start + step;
        const cuts = sorted.length <= 2 ? sorted : [middle];

        for (const edge of cuts) {
          if (edge < offset + min || edge > end - min) continue;
          append(offset, edge);
          offset = edge;
        }
      }

      append(offset, end);
      offset = end;
    }

    return pieces;
  });
}

const encodeKey = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

const identify = Effect.fnUntraced(function* (
  film: Composition,
  part: Part,
  assets: Assets,
  engine: string,
  typeface: string,
) {
  const { scene } = part.shot;
  const font = scene.layers.some((l) => l.kind === "text") ? typeface : "";
  const video = scene.video;

  const layers = scene.layers.map((original) => {
    const clipped = relativeLayer(original, scene.frames, part.from, part.until);

    const layer = {
      ...clipped,
      ...(clipped.motion !== undefined && {
        motion: {
          from: clipped.motion.from - part.from,
          until: clipped.motion.until - part.from,
        },
      }),
      from: (clipped.from ?? 0) - part.from,
      until: (clipped.until ?? scene.frames) - part.from,
    };

    return layer.kind === "image" ? { ...layer, src: assets.get(layer.src)?.digest ?? "" } : layer;
  });

  const info = {
    engine,
    font,
    width: film.width,
    height: film.height,
    fps: film.fps,
    frames: part.until - part.from,
    fadeIn:
      (scene.fadeIn ?? 0) > part.from + (scene.fadeInOffset ?? 0)
        ? [scene.fadeIn ?? 0, part.from + (scene.fadeInOffset ?? 0)]
        : null,
    fadeOut:
      scene.frames - part.until + (scene.fadeOutOffset ?? 0) < (scene.fadeOut ?? 0)
        ? [scene.fadeOut ?? 0, scene.frames - part.until + (scene.fadeOutOffset ?? 0)]
        : null,
    background: scene.background,
    layers,
    video:
      video === undefined
        ? null
        : {
            digest: assets.get(video.src)?.digest ?? "",
            offset: sourceAt(video, part.from),
            ...(video.speed !== undefined && { speed: video.speed }),
            filterThreads,
          },
  };

  return yield* sha256(yield* encodeKey(canonicalJson(info)).pipe(Effect.orDie));
});

export type Report = (line: string) => Effect.Effect<void>;

export const engineVersion = Effect.map(
  runChecked("ffmpeg", ["-version"]),
  (version) => "cutfac-" + ENCODE_REVISION + ":" + version.slice(0, 4096),
);

export const encodeParts = Effect.fn("composition.encodeParts")(
  function* (
    film: Composition,
    range: FrameRange,
    parts: readonly Part[],
    assets: Assets,
    dir: string,
    focus: TimelineFrame,
    report: Report,
    priority: Priority,
    engine: string,
  ) {
    const mix = soundtrack(film, parts, assets, range);

    const musicKey = yield* sha256(
      yield* encodeKey(canonicalJson({ engine, ...mix.identity })).pipe(Effect.orDie),
    );

    const audio = musicKey + ".m4a";
    const sound = materialize(audio, dir, priority, (file) => encodeAudio(mix, file));
    const total = range.until - range.from;

    if (usesGpuFeatures(film)) {
      const file = `gpu-${range.from}-${range.until}.mp4`;

      const [, mixed] = yield* Effect.all(
        [renderGpuFrames({ film, range, assets, destination: `${dir}/${file}` }), sound],
        { concurrency: 2 },
      );

      yield* report(`Rendered ${total}/${total}`);
      yield* trimCache(new Set([audio])).pipe(Effect.ignore);

      return { files: [file], audio, encoded: total, mixed };
    }

    const typeface = parts.some((p) => p.shot.scene.layers.some((l) => l.kind === "text"))
      ? yield* fontDigest
      : "";

    const plan = yield* Effect.forEach(pictureParts(film, parts), (part) =>
      Effect.map(identify(film, part, assets, engine, typeface), (key) => ({ key, part })),
    );

    const unique = new Map<string, Part>();
    const counts = new Map<string, number>();

    const distance = ({ shot, from, until }: Part) =>
      Math.max(shot.from + from - focus, focus - shot.from - until + 1, 0);

    for (const { key, part } of plan) {
      const prior = unique.get(key);

      if (prior === undefined || distance(part) < distance(prior)) unique.set(key, part);
      counts.set(key, (counts.get(key) ?? 0) + part.until - part.from);
    }

    const queue = [...unique].toSorted((a, b) => distance(a[1]) - distance(b[1]));
    const completed = yield* Ref.make(0);

    const video = Effect.forEach(
      queue,
      ([key, part]) =>
        Effect.gen(function* () {
          const fresh = yield* materialize(key + ".mp4", dir, priority, (file, scratch) =>
            encodePart(film, part, assets, scratch, file),
          );

          const done = yield* Ref.updateAndGet(completed, (n) => n + (counts.get(key) ?? 0));
          yield* report(`Rendered ${done}/${total}`);

          return fresh ? part.until - part.from : 0;
        }),
      { concurrency: 2 },
    );

    const [results, mixed] = yield* Effect.all([video, sound], { concurrency: 2 });

    const encoded = results.reduce((n, r) => n + r, 0);
    yield* report(`Encoded ${encoded} new frames, reused ${total - encoded} frames`);
    const files = plan.map((p) => p.key + ".mp4");
    yield* trimCache(new Set([...files, audio])).pipe(Effect.ignore);

    return { files, audio, encoded, mixed };
  },
  Effect.mapError((error) => new CommandFailed({ message: error.message })),
);

export const frameParts = Effect.fn("composition.frameParts")(function* (
  film: Composition,
  frames: ReadonlyArray<TimelineFrame>,
) {
  const shots = timeline(film);

  return yield* Effect.forEach(frames, (frame) =>
    Effect.gen(function* () {
      const [part, ...rest] = pictureParts(
        film,
        splitRange(shots, { from: frame, until: frame + 1 }),
      );

      if (part === undefined || rest.length > 0)
        return yield* new CommandFailed({ message: `No single picture at frame ${frame}` });

      return part;
    }),
  );
});

export const encodePictures = Effect.fn("composition.encodePictures")(
  function* (
    film: Composition,
    parts: ReadonlyArray<Part>,
    assets: Assets,
    dir: string,
    priority: Priority,
    engine: string,
  ) {
    if (parts.length === 0) return [];

    if (usesGpuFeatures(film))
      return yield* Effect.forEach(parts, ({ shot, from, until }, index) =>
        Effect.gen(function* () {
          const destination = `${dir}/gpu-${index}.mp4`;
          const range = { from: shot.from + from, until: shot.from + until };
          yield* renderGpuFrames({ film, range, assets, destination });

          return destination;
        }),
      );

    const typeface = parts.some((part) => part.shot.scene.layers.some((l) => l.kind === "text"))
      ? yield* fontDigest
      : "";

    const plan = yield* Effect.forEach(parts, (part) =>
      Effect.map(identify(film, part, assets, engine, typeface), (key) => ({ key, part })),
    );

    const unique = new Map<string, Part>();

    for (const { key, part } of plan) {
      if (!unique.has(key)) unique.set(key, part);
    }

    yield* Effect.forEach(
      [...unique],
      ([key, part]) =>
        Effect.asVoid(
          materialize(key + ".mp4", dir, priority, (file, scratch) =>
            encodePart(film, part, assets, scratch, file),
          ),
        ),
      { concurrency: 2 },
    );

    const files = plan.map(({ key }) => key + ".mp4");

    yield* trimCache(new Set(files)).pipe(Effect.ignore);

    return files.map((file) => `${dir}/${file}`);
  },
  Effect.mapError((error) => new CommandFailed({ message: error.message })),
);
