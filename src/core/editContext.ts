import { Effect, Option } from "effect";

import { anchorSelection } from "./clipSelection.ts";
import {
  type LiveComposition,
  frameAt,
  frameUntil,
  type TimelineFrame,
  secondsAt,
  totalFrames,
  timeline,
} from "./composition.ts";
import { mediaOptions } from "./compositionEncode.ts";
import { renderRange, verifyCompositionMedia } from "./compositionExport.ts";
import { editDir, itemRel } from "./editFiles.ts";
import type { Item } from "./items.ts";
import { ffmpeg, type MediaKind } from "./media.ts";
import type { EditContext, FollowUp, Region } from "./schema.ts";
import { Workspace } from "./workspace.ts";

/** Clip length when the request names a single point instead of a range. */
const POINT_CLIP_SECONDS = 3;

/** The range as a clip and the frame with the region drawn on it, as the user saw them. */
export const buildContext = Effect.fnUntraced(function* (
  item: Item,
  f: FollowUp,
  mediaName: string,
  kind: MediaKind,
  live?: LiveComposition,
  master?: string,
) {
  if (live !== undefined) {
    const result = yield* liveContext(item, f, live, master);
    const anchor = anchorSelection(live.film, { start: f.timecode, end: f.end, region: f.region });

    return Option.isSome(anchor)
      ? { ...result, context: { ...result.context, anchor: anchor.value } }
      : result;
  }

  const ws = yield* Workspace;
  const sourceAbs = yield* ws.abs(`${item.dir}/${mediaName}`);
  const dir = editDir(item, f.id);
  const warnings: string[] = [];
  yield* ws.mkdir(dir);

  /** One ffmpeg output for the agent; a failure becomes a warning instead of failing the request. */
  const attempt = (label: string, out: string, args: (outAbs: string) => ReadonlyArray<string>) =>
    Effect.flatMap(ws.abs(out), (outAbs) => ffmpeg(args(outAbs))).pipe(
      Effect.as(itemRel(item, out)),
      Effect.tapError((error) => Effect.sync(() => warnings.push(`${label}: ${error.message}`))),
      Effect.option,
      Effect.map(Option.getOrUndefined),
    );

  const start = f.timecode;

  const clip =
    kind === "video" && start !== undefined
      ? yield* attempt("clip", `${dir}/clip.mp4`, (out) => clipArgs(sourceAbs, out, start, f.end))
      : undefined;

  const marked = f.region?.at ?? f.timecode;

  const frame =
    kind === "image" || marked !== undefined
      ? yield* attempt("frame", `${dir}/frame.png`, (out) =>
          frameArgs(sourceAbs, out, kind === "video" ? marked : undefined, f.region),
        )
      : undefined;

  const context: EditContext = { clip, frame };

  return { context, warnings };
});

/** Frame-accurate re-encode of [start, end); a single point becomes a short clip from it. */
export function clipArgs(
  src: string,
  out: string,
  start: number,
  end?: number,
  scene?: { timescale: string | undefined; pixelFormat: string | undefined },
): string[] {
  const duration = end === undefined ? POINT_CLIP_SECONDS : end - start;

  return [
    "-ss",
    String(start),
    "-i",
    src,
    "-t",
    duration.toFixed(3),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    scene === undefined ? "23" : "18",
    "-pix_fmt",
    scene?.pixelFormat ?? "yuv420p",
    "-c:a",
    "aac",
    ...(scene === undefined ? [] : ["-b:a", "192k"]),
    ...(scene?.timescale === undefined ? [] : ["-video_track_timescale", scene.timescale]),
    "-movflags",
    "+faststart",
    out,
  ];
}

export function frameArgs(src: string, out: string, at?: number, region?: Region): string[] {
  const seek = at === undefined ? [] : ["-ss", String(at)];
  const box = region === undefined ? [] : ["-vf", drawboxFilter(region)];

  return [...seek, "-i", src, "-frames:v", "1", ...box, out];
}

const fixed4 = (v: number) => v.toFixed(4);

/** ffmpeg drawbox in frame-relative units, so the stored region works at any resolution. */
export function drawboxFilter(r: Region): string {
  const [x, y, w, h] = [r.x, r.y, r.w, r.h].map(fixed4);

  return `drawbox=x=iw*${x}:y=ih*${y}:w=iw*${w}:h=ih*${h}:color=red@0.9:t=8`;
}

const publishedContext = Effect.fn("edits.publishedContext")(
  function* (
    item: Item,
    live: LiveComposition,
    master: string,
    request: FollowUp,
    from: TimelineFrame,
    until: TimelineFrame,
    at: TimelineFrame,
    file: string,
    clip: string,
  ) {
    const ws = yield* Workspace;
    const source = `${item.dir}/${master}`;
    const digest = yield* ws.digest(source);

    if (master !== `history/compositions/${digest}.mp4`) return false;
    const { film } = live;
    const { fps } = film;
    const count = until - from;

    const args = [
      "-nostdin",
      "-filter_threads",
      "1",
      ...mediaOptions,
      "-ss",
      String(secondsAt(fps, from)),
      "-i",
      yield* ws.regularFile(source),
    ];

    if (request.timecode !== undefined) {
      const boundary = timeline(film).some((shot) => shot.from === from);

      const video = boundary
        ? ["-c:v", "copy"]
        : ["-c:v", "libx264", "-crf", "19", "-preset", "superfast", "-threads:v", "3", "-bf", "0"];

      args.push(
        "-map",
        "0:v:0",
        "-map",
        "0:a:0",
        "-t",
        String(secondsAt(fps, count)),
        ...video,
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-video_track_timescale",
        String(fps.num),
        "-movie_timescale",
        "48000",
        "-movflags",
        "+faststart",
        yield* ws.abs(clip),
      );
    }

    const filters = [`select=eq(n\\,${at - from})`];

    if (request.region !== undefined) filters.push(drawboxFilter(request.region));
    yield* ffmpeg([
      ...args,
      "-map",
      "0:v:0",
      "-an",
      "-vf",
      filters.join(","),
      "-frames:v",
      "1",
      "-threads:v",
      "1",
      "-compression_level",
      "1",
      yield* ws.abs(file),
    ]);

    if (request.timecode !== undefined) yield* verifyCompositionMedia(film, count, clip);

    return (yield* ws.exists(file)) && (yield* ws.digest(source)) === digest;
  },
  Effect.orElseSucceed(() => false),
);

const liveContext = Effect.fn("edits.liveContext")(
  function* (item: Item, f: FollowUp, live: LiveComposition, master?: string) {
    const ws = yield* Workspace;
    const { film, revision } = live;
    const { fps } = film;
    const time = f.region?.at ?? f.timecode;
    const context: EditContext = { revision };

    if (time === undefined) return { context, warnings: [] };
    const dir = editDir(item, f.id);
    yield* ws.safeDirectory(dir);
    const frames = totalFrames(film);
    const at = Math.min(frames - 1, frameAt(fps, time));
    const from = Math.min(frames - 1, frameAt(fps, f.timecode ?? time));
    const end = f.end ?? (f.timecode ?? time) + POINT_CLIP_SECONDS;

    const until =
      f.timecode === undefined
        ? from + 1
        : Math.min(
            frames,
            Math.max(from + 1, frameUntil(fps, end)),
            from + Math.ceil((6 * fps.num) / fps.den),
          );

    const render = (start: TimelineFrame, stop: TimelineFrame) =>
      renderRange(item, live, { from: start, until: stop }, at, () => Effect.void);

    const file = `${dir}/frame.png`;
    const clip = `${dir}/clip.mp4`;
    const within = at >= from && at < until;

    const reused =
      within &&
      live.published &&
      master !== undefined &&
      (yield* publishedContext(item, live, master, f, from, until, at, file, clip));

    if (!reused) {
      const made = yield* render(from, until);
      const picture = within ? made : yield* render(at, at + 1);
      yield* ffmpeg(
        frameArgs(
          yield* ws.regularFile(picture.file),
          yield* ws.abs(file),
          secondsAt(fps, within ? at - from : 0),
          f.region,
        ),
      );

      if (f.timecode !== undefined) yield* ws.publish(made.file, clip);
    }

    return {
      context: {
        ...context,
        frame: itemRel(item, file),
        clip: f.timecode === undefined ? undefined : itemRel(item, clip),
      },
      warnings: [],
    };
  },
  Effect.scoped,
  Effect.catch((error) => Effect.succeed({ context: {}, warnings: [error.message] })),
);
