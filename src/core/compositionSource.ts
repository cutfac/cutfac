import { Context, Effect, Layer, Option, Schema, Scope, Semaphore } from "effect";

import { Composition, FrameRate, type LiveComposition } from "./composition.ts";
import { mediaOptions } from "./compositionEncode.ts";
import { describeFilm, sourceFile } from "./compositionRevision.ts";
import { Conflict, InvalidRequest } from "./errors.ts";
import { slugify } from "./fileName.ts";
import type { Item } from "./items.ts";
import { parseProbe, probeStreams } from "./media.ts";
import { Workspace } from "./workspace.ts";
import { canMemoize } from "./workspaceFiles.ts";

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
  const data = yield* probeStreams(yield* ws.regularFile(full), mediaOptions);
  const video = data.streams?.find((s) => s.codec_type === "video");
  const probe = parseProbe(data);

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
