import { Effect, Option } from "effect";

import { clipArgs } from "./editContext.ts";
import { CommandFailed, Conflict, InvalidRequest, type WorkspaceError } from "./errors.ts";
import { recordMedia } from "./historyMedia.ts";
import { getItem, shortId, type Item } from "./items.ts";
import { ffmpeg, parseProbe, probeStreams } from "./media.ts";
import { commitRender, type RenderCommit } from "./renderCommit.ts";
import {
  activeBatch,
  originalFile,
  readSequence,
  sameFile,
  savedVersion,
  saveSequence,
  sceneDir,
  sceneFile,
  type Sequence,
} from "./scenes.ts";
import { SCENE_FILE, sceneAddress, sceneId } from "./sceneSchema.ts";
import { Workspace, type FileStat } from "./workspace.ts";

export const inspectScene = Effect.fn("scenes.inspect")(function* (file: string) {
  const ws = yield* Workspace;
  const info = yield* probeStreams(yield* ws.abs(file));
  const video = info.streams?.find((stream) => stream.codec_type === "video");
  const parsed = parseProbe(info);
  const duration = Number(video?.duration ?? parsed.duration);

  if (
    parsed.videoCodec !== "h264" ||
    parsed.fps <= 0 ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    parsed.width === 0 ||
    parsed.height === 0 ||
    (parsed.hasAudio && parsed.audioCodec !== "aac")
  ) {
    return yield* new CommandFailed({
      message: "Scenes need playable H.264 MP4 video and optional AAC audio.",
    });
  }

  const format = [
    parsed.width,
    parsed.height,
    parsed.fps,
    video?.time_base,
    video?.pix_fmt,
    parsed.hasAudio,
  ].join("/");

  return {
    duration,
    format,
    fps: parsed.fps,
    audio: parsed.hasAudio,
    timescale: video?.time_base?.split("/")[1],
    pixelFormat: video?.pix_fmt,
  };
});

const checkUnchanged = Effect.fnUntraced(function* (file: string, expected: FileStat | undefined) {
  const ws = yield* Workspace;
  const current = (yield* ws.exists(file)) ? yield* ws.stat(file) : undefined;

  if (!sameFile(current, expected)) {
    return yield* new Conflict({ message: "The video changed. The newer file has been kept." });
  }
});

interface Published {
  readonly stat: FileStat;
  readonly from: Option.Option<string>;
  readonly to: Option.Option<string>;
}

const publish = Effect.fnUntraced(function* (
  item: Item,
  media: string,
  temp: string,
  expected: FileStat | undefined,
  history: boolean,
  record: (published: Published) => Effect.Effect<void, WorkspaceError, Workspace>,
  commit?: RenderCommit,
) {
  const ws = yield* Workspace;
  const dest = `${item.dir}/${media}`;
  yield* checkUnchanged(dest, expected);

  if (history) yield* recordMedia(item, [{ media, start: true }], { cause: "outside" });
  const from = history ? yield* savedVersion(item, media, expected) : Option.none<string>();

  if (history) yield* checkUnchanged(dest, expected);
  const move = ws.importFile(yield* ws.abs(temp), dest);

  const settle = Effect.gen(function* () {
    if (history) yield* recordMedia(item, [{ media }], { cause: "edit" });

    const stat = yield* ws.stat(dest);
    const to = history ? yield* savedVersion(item, media, stat) : Option.none<string>();
    yield* record({ stat, from, to });
  });

  if (commit === undefined) return yield* Effect.andThen(move, settle);

  // The published file and the metadata that describes it are recorded together.
  yield* commitRender(commit.check, move, commit.committed).pipe(
    Effect.andThen(
      Effect.catch(settle, (error) =>
        commit.warn(`MP4 saved. Could not save its scene sequence: ${error.message}`),
      ),
    ),
    Effect.uninterruptible,
  );
});

// Decode each AAC track with its own priming, padding or trimming it to its picture before joining.
const soundtrack = (files: readonly string[], durations: readonly number[]) => {
  const tracks = durations.map(
    (duration, i) => `[${i + 1}:a:0]apad,atrim=duration=${duration},asetpts=PTS-STARTPTS[a${i}]`,
  );

  const concat =
    durations.map((_, i) => `[a${i}]`).join("") + `concat=n=${files.length}:v=0:a=1[sound]`;

  return [
    ...files.flatMap((file) => ["-i", file]),
    "-filter_complex",
    [...tracks, concat].join(";"),
    "-map",
    "0:v:0",
    "-map",
    "[sound]",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
  ];
};

export const joinScenes = Effect.fn("scenes.join")(function* (
  parent: Item,
  plan: Sequence,
  source: "originals" | readonly number[],
  commit?: RenderCommit,
) {
  const ws = yield* Workspace;
  const dir = sceneDir(parent, plan);
  const output = plan.output;
  const originals = source === "originals";

  if (plan.clips.length !== plan.shots.length || (!originals && !plan.joined)) {
    return yield* new Conflict({ message: "The first render hasn't finished." });
  }

  const parts = yield* Effect.forEach(
    plan.clips,
    (clip, index) =>
      Effect.gen(function* () {
        const number = index + 1;

        const file = originals
          ? originalFile(parent, plan, number)
          : sceneFile(parent, plan, number);

        const stamp = yield* ws.stat(file);

        if (!originals && stamp.mtime !== source[index]) {
          return yield* new Conflict({
            message: "The scene has changed. Check it before applying.",
          });
        }

        const info = yield* inspectScene(file);

        const saved =
          originals || sameFile(clip, stamp)
            ? clip.saved
            : Option.getOrUndefined(
                yield* savedVersion(
                  yield* getItem(sceneId(parent.id, plan.batch, number)),
                  SCENE_FILE,
                  stamp,
                ),
              );

        return { file, stamp, info, clip, saved, absolute: yield* ws.abs(file) };
      }),
    { concurrency: 2 },
  );

  const first = parts[0];

  if (first === undefined || parts.some((p) => p.info.format !== first.info.format)) {
    return yield* new CommandFailed({
      message:
        "Use the same frame size, pixel format, frame rate, time base and audio layout in every scene.",
    });
  }

  if (
    !originals &&
    parts.every(
      (p) => sameFile(p.stamp, p.clip) || (p.saved !== undefined && p.saved === p.clip.saved),
    )
  ) {
    return yield* new Conflict({ message: "No scene changes to apply." });
  }

  const key = yield* shortId;
  const list = `${dir}/.join-${key}.txt`;
  const temp = `${dir}/.join-${key}.mp4`;
  const durations = parts.map((p) => p.info.duration);

  const audio = first.info.audio
    ? soundtrack(
        parts.map((p) => p.absolute),
        durations,
      )
    : ["-map", "0:v:0", "-an"];

  yield* Effect.gen(function* () {
    yield* ws.writeText(
      list,
      parts
        .map(({ file, info }) => `file ${file.slice(dir.length + 1)}\nduration ${info.duration}\n`)
        .join(""),
    );
    yield* ffmpeg([
      "-copyts",
      "-f",
      "concat",
      "-safe",
      "1",
      "-i",
      yield* ws.abs(list),
      ...audio,
      "-c:v",
      "copy",
      "-movflags",
      "+faststart",
      yield* ws.abs(temp),
    ]);
    const joined = yield* inspectScene(temp);
    const total = durations.reduce((sum, d) => sum + d, 0);

    if (
      Math.abs(joined.duration - total) > 1 / first.info.fps + 0.01 ||
      joined.audio !== first.info.audio
    ) {
      return yield* new CommandFailed({
        message: "The joined video didn't match the scene durations or audio.",
      });
    }

    if (!Option.contains(yield* activeBatch(parent), plan.batch)) {
      return yield* new Conflict({ message: "Another render replaced these scenes." });
    }

    for (const { file, stamp } of parts) yield* checkUnchanged(file, stamp);

    const clips = originals
      ? plan.clips
      : parts.map(({ stamp, info, saved }) => ({ ...stamp, duration: info.duration, saved }));

    const saveJoined = ({ stat: master, from, to }: Published) => {
      const assemblies = { ...plan.assemblies };

      if (Option.isSome(from)) assemblies[from.value] = plan.clips;

      if (Option.isSome(to)) assemblies[to.value] = clips;

      return saveSequence(parent, { ...plan, clips, master, assemblies, joined: true });
    };

    yield* publish(parent, output, temp, plan.master, !originals, saveJoined, commit);
  }).pipe(Effect.ensuring(Effect.ignore(Effect.all([ws.remove(list), ws.remove(temp)]))));
});

export const trimScene = Effect.fn("scenes.trim")(function* (
  item: Item,
  version: number,
  start: number,
  end: number,
) {
  const ws = yield* Workspace;
  const address = sceneAddress(item.id);

  if (Option.isNone(address))
    return yield* new InvalidRequest({ message: "Choose a scene first." });
  const { parent, batch, number } = address.value;
  const owner = yield* getItem(parent);
  const plan = yield* readSequence(owner, batch);

  if (number > plan.clips.length || !Option.contains(yield* activeBatch(owner), batch)) {
    return yield* new Conflict({ message: "The scene is no longer available." });
  }

  const file = sceneFile(owner, plan, number);
  const before = yield* ws.stat(file);

  if (before.mtime !== version)
    return yield* new Conflict({ message: "The scene has changed. Select the range again." });
  const info = yield* inspectScene(file);

  if (start < 0 || end > info.duration + 0.01 || end - start < 1 / info.fps - 0.001) {
    return yield* new InvalidRequest({
      message: "Choose a range inside the scene at least one frame long.",
    });
  }

  const temp = `${item.dir}/.trim-${yield* shortId}.mp4`;

  yield* Effect.gen(function* () {
    yield* ffmpeg(clipArgs(yield* ws.abs(file), yield* ws.abs(temp), start, end, info));
    const cut = yield* inspectScene(temp);

    if (
      cut.format !== info.format ||
      Math.abs(cut.duration - (end - start)) > 1 / info.fps + 0.01
    ) {
      return yield* new CommandFailed({
        message: "The cut didn't match the selected range or video format.",
      });
    }

    yield* publish(item, SCENE_FILE, temp, before, true, () => Effect.void);
  }).pipe(Effect.ensuring(Effect.ignore(ws.remove(temp))));
});
