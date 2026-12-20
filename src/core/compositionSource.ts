import { Context, Effect, Layer, Option, Ref, Schema, Scope, Semaphore } from "effect";

import type { ClipCommand } from "./clipCommands.ts";
import { Composition, FrameRate, secondsAt, type LiveComposition } from "./composition.ts";
import { describeFilm, sourceFile } from "./compositionRevision.ts";
import { Conflict, InvalidRequest } from "./errors.ts";
import { slugify } from "./fileName.ts";
import type { Item } from "./items.ts";
import { parseProbe, probeStreams, mediaOptions, type FfprobeOutput } from "./media.ts";
import { Workspace } from "./workspace.ts";
import { canMemoize } from "./workspaceFiles.ts";

export type SourceColor = {
  readonly transfer: "sdr" | "hlg" | "pq";
  readonly primaries: "bt709" | "bt2020" | "other";
  readonly matrix: "bt709" | "bt2020" | "bt601" | "other";
  readonly range: "limited" | "full";
};

export interface ColorFields {
  readonly color_transfer?: string | undefined;
  readonly color_primaries?: string | undefined;
  readonly color_space?: string | undefined;
  readonly color_range?: string | undefined;
}

const TRANSFER = Schema.Literals(["arib-std-b67", "smpte2084"]);

const PRIMARIES = Schema.Literals(["bt709", "bt2020"]);

const MATRIX = Schema.Literals(["bt709", "bt2020nc", "bt2020c", "smpte170m", "bt470bg"]);

const RANGE = Schema.Literals(["tv", "pc"]);

const lower = (value: string | undefined) => value?.toLowerCase() ?? "";

const unknown = (value: string | undefined) => value === undefined || value === "unknown";

const mapPrimaries = (raw: string | undefined) => {
  const value = Schema.decodeUnknownOption(PRIMARIES)(lower(raw));

  if (Option.isSome(value)) return value.value;

  return unknown(raw) ? "bt709" : "other";
};

const mapMatrix = (raw: string | undefined): SourceColor["matrix"] => {
  const value = Schema.decodeUnknownOption(MATRIX)(lower(raw));

  if (Option.isNone(value)) return unknown(raw) ? "bt709" : "other";

  switch (value.value) {
    case "bt709":
      return "bt709";
    case "bt2020nc":
    case "bt2020c":
      return "bt2020";
    default:
      return "bt601";
  }
};

/** The source's color description from ffprobe's stream fields; absent or unknown values are SDR. */
export function sourceColor(fields: ColorFields | undefined): SourceColor {
  const transfer = Schema.decodeUnknownOption(TRANSFER)(lower(fields?.color_transfer));
  const range = Schema.decodeUnknownOption(RANGE)(lower(fields?.color_range));

  return {
    transfer: Option.match(transfer, {
      onNone: () => "sdr",
      onSome: (value) => (value === "smpte2084" ? "pq" : "hlg"),
    }),
    primaries: mapPrimaries(fields?.color_primaries),
    matrix: mapMatrix(fields?.color_space),
    // YUV video defaults to limited range when H.273 leaves it unspecified.
    range: Option.match(range, {
      onNone: () => "limited",
      onSome: (value) => (value === "pc" ? "full" : "limited"),
    }),
  };
}

function sourceInfo(streams: FfprobeOutput) {
  const info = parseProbe(streams);
  const video = streams.streams?.find((s) => s.codec_type === "video");
  const origin = Number(streams.format?.start_time);
  const start = Math.max(0, (info.videoStart ?? 0) - (Number.isFinite(origin) ? origin : 0));
  const duration = Number(video?.duration);
  const end = Number.isFinite(duration) && duration > 0 ? start + duration : info.duration;

  return { ...info, start, end, video, color: sourceColor(video) };
}

export type SourceInfo = ReturnType<typeof sourceInfo>;

const probes = Ref.makeUnsafe(new Map<string, SourceInfo>());

export const probeSource = Effect.fn("composition.probeSource")(function* (
  path: string,
  stamp: string,
) {
  const known = (yield* Ref.get(probes)).get(stamp);

  if (known !== undefined) return known;

  const result = sourceInfo(yield* probeStreams(path, mediaOptions));

  yield* Ref.update(probes, (entries) => {
    if (entries.size >= 512) entries.clear();
    entries.set(stamp, result);

    return entries;
  });

  return result;
});

export const replacementInfo = Effect.fn("composition.replacementInfo")(function* (
  item: Pick<Item, "dir">,
  src: string,
) {
  const ws = yield* Workspace;
  const full = item.dir + "/" + src;
  const stamp = yield* ws.identity(full);
  const info = yield* probeSource(yield* ws.regularFile(full), stamp);

  if (info.width <= 0 || info.height <= 0 || info.end <= 0)
    return yield* new InvalidRequest({ message: "Choose a readable video." });

  return { stamp, duration: info.end };
});

export const checkReplacement = Effect.fn("composition.checkReplacement")(function* (
  item: Item,
  doc: Pick<LiveComposition, "film" | "assets">,
  command: Extract<ClipCommand, { kind: "replace" }>,
) {
  const { src, range, offset = 0 } = command;
  const stamp = doc.assets[src];

  if (stamp === undefined || stamp === "missing")
    return yield* new InvalidRequest({ message: "Select an available video." });
  const info = yield* replacementInfo(item, src);
  const last = secondsAt(doc.film.fps, offset + range.until - range.from - 1);

  if (info.duration <= last)
    return yield* new InvalidRequest({
      message: "Choose a longer replacement video or an earlier start time.",
    });

  if (info.stamp !== stamp || (command.stamp !== undefined && command.stamp !== stamp))
    return yield* new Conflict({ message: "The replacement changed. Select it again." });
});

const even = (n: number) => Math.ceil(n / 2) * 2;

function sourceRate(average: string | undefined, nominal: string | undefined) {
  for (const value of [average, nominal]) {
    const [num, den] = value?.split("/").map(Number) ?? [];
    const rate = Schema.decodeUnknownOption(FrameRate)({ num, den });

    if (Option.isSome(rate)) return rate.value;
  }

  return { num: 30, den: 1 };
}

export const editableSource = Effect.fn("composition.editableSource")(function* (
  item: Item,
  src: string,
) {
  const ws = yield* Workspace;

  if (yield* ws.exists(sourceFile(item)))
    return yield* new Conflict({ message: "This item already has an editable film." });
  const file = item.media.find((m) => m.kind === "video" && m.name === src);

  if (file === undefined)
    return yield* new InvalidRequest({ message: "Select a video in this item." });
  const full = `${item.dir}/${src}`;
  const stamp = yield* ws.identity(full);
  const probe = yield* probeSource(yield* ws.regularFile(full), stamp);
  const { video } = probe;

  if (video === undefined || probe.duration <= 0)
    return yield* new InvalidRequest({ message: "Cannot read the source video." });
  const rotation = video.side_data_list?.find((side) => side.rotation !== undefined)?.rotation ?? 0;
  const portrait = Math.abs(rotation % 180) === 90;
  const fps = sourceRate(video.avg_frame_rate, video.r_frame_rate);
  const frames = Math.max(1, Math.round((probe.duration * fps.num) / fps.den));
  const aspect = file.aspect === undefined ? "" : `[${file.aspect}] `;
  const stem = slugify(src.replace(/^\[\d+x\d+\]\s*/u, "").replace(/\.[^.]+$/u, "")) || "video";
  let output = `${aspect}${stem}-edit.mp4`;

  for (let n = 2; yield* ws.exists(`${item.dir}/${output}`); n++)
    output = `${aspect}${stem}-edit-${n}.mp4`;

  const film = yield* Schema.decodeEffect(Composition)({
    version: 1,
    output,
    fps,
    width: even(portrait ? probe.height : probe.width),
    height: even(portrait ? probe.width : probe.height),
    scenes: [{ id: "source", frames, background: "#000000", video: { src }, layers: [] }],
  }).pipe(
    Effect.mapError(
      (error) =>
        new InvalidRequest({ message: `This video cannot be edited directly. ${error.message}` }),
    ),
  );

  const doc = yield* describeFilm(item, film);

  if (doc.assets[src] !== stamp)
    return yield* new Conflict({ message: "This video changed while opening it." });

  return { ...doc, published: false, changes: [] } satisfies LiveComposition;
});

const makeFootagePreview = Effect.gen(function* () {
  const scope = yield* Scope.Scope;
  const gate = yield* Semaphore.make(1);

  return Effect.fn("composition.previewSource")(function* (item: Item, src: string) {
    const ws = yield* Workspace;
    const doc = yield* editableSource(item, src);

    if (canMemoize(doc.assets[src])) {
      yield* ws
        .digest(`${item.dir}/${src}`)
        .pipe(gate.withPermitsIfAvailable(1), Effect.ignore, Effect.forkIn(scope));
    }

    return doc;
  });
});

export class FootagePreview extends Context.Service<
  FootagePreview,
  Effect.Success<typeof makeFootagePreview>
>()("cutfac/FootagePreview") {
  static readonly layer = Layer.effect(FootagePreview, makeFootagePreview);
}
