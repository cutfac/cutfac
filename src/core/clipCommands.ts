import { Result, Schema } from "effect";

import { binding, editLayers, interval, LayerCommand } from "./clipLayers.ts";
import { retimeClip, sliceClip } from "./clipSlice.ts";
import {
  Composition,
  FrameIndex,
  Scene,
  timeline,
  totalFrames,
  type FrameRange,
} from "./composition.ts";
import { footage } from "./compositionScene.ts";
import { measure, type SourceFrame } from "./compositionTime.ts";

export const ReplacementInfo = Schema.Struct({
  duration: Schema.Finite.check(Schema.isGreaterThan(0)),
  stamp: Schema.NonEmptyString,
});

const Picture = Schema.Struct({
  ...interval,
  kind: Schema.Literal("replace"),
  src: footage.fields.src,
  stamp: Schema.optionalKey(ReplacementInfo.fields.stamp),
  offset: Schema.optionalKey(measure<SourceFrame>()),
  keepAudio: Schema.optionalKey(Schema.Boolean),
  keepLayers: Schema.optionalKey(Schema.Boolean),
});

const Volume = Schema.Struct({
  ...interval,
  kind: Schema.Literal("volume"),
  track: Schema.optionalKey(Schema.Literals(["clip", "voice"])),
  level: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
});

const Speed = Schema.Struct({
  ...interval,
  kind: Schema.Literal("speed"),
  rate: Schema.Finite.check(Schema.isBetween({ minimum: 0.5, maximum: 2 })),
});

export const ClipCommand = Schema.Union([
  Schema.Struct({ ...binding, kind: Schema.Literal("split"), at: FrameIndex }),
  Schema.Struct({ ...binding, kind: Schema.Literal("insert"), at: FrameIndex, scene: Scene }),
  Schema.Struct({ ...interval, kind: Schema.Literal("delete") }),
  Schema.Struct({ ...interval, kind: Schema.Literal("trim") }),
  Picture,
  Volume,
  Speed,
  LayerCommand,
]);

export type ClipCommand = typeof ClipCommand.Type;

const idGenerator = (film: Composition, extra?: string) => {
  const used = new Set(film.scenes.flatMap((s) => [s.id, s.clip?.id]));
  used.add(extra);

  return (scene: Scene) => {
    const prefix = Array.from(scene.clip?.id ?? scene.id)
      .slice(0, 70)
      .join("");

    let index = 2;

    while (used.has(prefix + "-" + index)) index++;
    const id = prefix + "-" + index;
    used.add(id);

    return id;
  };
};

function replace(scene: Scene, cmd: typeof Picture.Type, offset: number): Scene {
  const { clipAudio, ...base } = scene;
  const sound = cmd.keepAudio === false ? undefined : (clipAudio ?? scene.video);

  return {
    ...base,
    video: {
      src: cmd.src,
      offset: (cmd.offset ?? 0) + offset,
      ...(sound === undefined && cmd.keepAudio !== false && { volume: 0 }),
    },
    ...(sound !== undefined && { clipAudio: sound }),
    layers: cmd.keepLayers === false ? [] : scene.layers,
  };
}

function volume(scene: Scene, cmd: typeof Volume.Type): Scene {
  const key =
    cmd.track === "voice" ? "audio" : scene.clipAudio === undefined ? "video" : "clipAudio";

  const current = scene[key];

  return current !== undefined && (current.volume ?? 1) !== cmd.level
    ? { ...scene, [key]: { ...current, volume: cmd.level } }
    : scene;
}

function splice(film: Composition, command: Exclude<ClipCommand, LayerCommand>) {
  const scenes: Scene[] = [];
  const count: number = totalFrames(film);

  const range: FrameRange =
    "at" in command ? { from: command.at, until: command.at } : command.range;

  const insert = command.kind === "insert" ? command.scene : undefined;

  if (
    insert !== undefined &&
    (insert.clip !== undefined ||
      film.scenes.some((s) => s.id === insert.id || s.clip?.id === insert.id))
  )
    return Result.fail("Insert a new shot with its own unused ID.");

  if (command.kind === "split" && (command.at === 0 || command.at >= count))
    return Result.fail("Split inside the clip.");

  if (command.kind === "delete" && range.from === 0 && range.until === count)
    return Result.fail("Keep at least one frame.");
  const newId = idGenerator(film, insert?.id);
  let edited = false;

  for (const shot of timeline(film)) {
    const { scene, from, until } = shot;

    if (range.from === from && insert !== undefined) scenes.push(insert);

    if (range.from >= until || range.until <= from) {
      if (command.kind !== "trim") scenes.push(scene);
      continue;
    }

    const start = Math.max(0, range.from - from);
    const end = Math.min(scene.frames, range.until - from);

    if (command.kind === "volume" && volume(scene, command) === scene) {
      scenes.push(scene);
      continue;
    }

    if (start > 0 && command.kind !== "trim") scenes.push(sliceClip(scene, 0, start, scene.id));

    if (start === end && insert !== undefined) scenes.push(insert);

    if (start < end && command.kind !== "delete") {
      const id = start === 0 || command.kind === "trim" ? scene.id : newId(scene);
      const clip = sliceClip(scene, start, end, id);

      switch (command.kind) {
        case "volume":
          scenes.push(volume(clip, command));
          break;
        case "replace":
          scenes.push(replace(clip, command, from + start - range.from));
          break;
        case "speed":
          scenes.push(retimeClip(clip, command.rate, film.fps));
          break;
        default:
          scenes.push(clip);
      }
    }

    if (end < scene.frames && command.kind !== "trim")
      scenes.push(sliceClip(scene, end, scene.frames, newId(scene)));
    edited = true;
  }

  if (insert !== undefined && range.from === count) scenes.push(insert);

  if (!edited && command.kind === "split") return Result.fail("There is already a cut here.");

  if (!edited && command.kind === "volume")
    return Result.fail("No matching audio needs a volume change.");
  const music = film.music;

  return Result.succeed({
    ...film,
    scenes,
    ...(command.kind === "trim" &&
      music !== undefined &&
      range.from > 0 && { music: { ...music, offset: (music.offset ?? 0) + range.from } }),
  });
}

const valid = Schema.decodeUnknownResult(Composition, { onExcessProperty: "error" });

export function applyClipCommand(
  film: Composition,
  command: ClipCommand,
): Result.Result<Composition, string> {
  const length = totalFrames(film);

  if (("at" in command ? command.at : command.range.until) > length)
    return Result.fail("Select a range inside the film.");

  const next: Result.Result<Composition, string> =
    "layerId" in command || command.kind === "caption"
      ? editLayers(film, command)
      : splice(film, command);

  if (Result.isFailure(next)) return next;
  const checked = valid(next.success);

  return Result.isFailure(checked)
    ? Result.fail(checked.failure.message)
    : Result.succeed(next.success);
}
