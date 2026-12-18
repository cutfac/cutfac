import { Effect } from "effect";

import {
  sampleAt,
  type Composition,
  type FrameRange,
  type Track,
  type Samples,
  type SceneFrame,
  type TimelineFrame,
  type Frames,
} from "./composition.ts";
import { type Assets, type Part, mediaOptions } from "./compositionEncode.ts";
import { ffmpeg } from "./media.ts";
import { Workspace } from "./workspace.ts";

interface Cue {
  readonly path: string;
  readonly digest: string;
  readonly volume: number;
  readonly start: Samples;
  readonly delay: Samples;
  readonly count: Samples;
}

export function soundtrack(
  film: Composition,
  parts: readonly Part[],
  assets: Assets,
  range: FrameRange,
) {
  const sample = (frame: Frames) => sampleAt(film.fps, frame);
  const first = sample(range.from);
  const total = sample(range.until) - first;
  const music: Cue[] = [];
  const voices: Cue[] = [];
  const clips: Cue[] = [];

  const add = (
    lane: Cue[],
    track: Track | undefined,
    offset: TimelineFrame | SceneFrame,
    from: TimelineFrame,
    until: TimelineFrame,
  ) => {
    if (track === undefined || track.volume === 0) return;
    const file = assets.get(track.src);

    if (file?.audio !== true) return;
    lane.push({
      digest: file.digest,
      path: file.path,
      volume: track.volume ?? 1,
      start: sample((track.offset ?? 0) + offset),
      delay: sample(from) - first,
      count: sample(until) - sample(from),
    });
  };

  add(music, film.music, range.from, range.from, range.until);

  for (const { shot, from, until } of parts) {
    add(clips, shot.scene.video, from, shot.from + from, shot.from + until);
    add(voices, shot.scene.audio, from, shot.from + from, shot.from + until);
  }

  const tracks = [music, clips, voices].filter((lane) => lane.length > 0);

  const identity = {
    clock: "pts-48k-v2",
    total,
    tracks: tracks.map((lane) =>
      lane.map(({ digest, volume, start, delay, count }) => ({
        digest,
        volume,
        start,
        delay,
        count,
      })),
    ),
  };

  return { identity, tracks };
}

export const encodeAudio = Effect.fn("composition.encodeAudio")(function* (
  mix: ReturnType<typeof soundtrack>,
  file: string,
) {
  const ws = yield* Workspace;
  const args = ["-nostdin", "-filter_complex_threads", "1"];
  const graph: string[] = [];
  const lanes: string[] = [];
  const silence = "anullsrc=r=48000:cl=stereo,aformat=sample_fmts=fltp";
  let i = 0;

  for (const track of mix.tracks) {
    let cursor = 0;
    const labels: string[] = [];

    for (const cue of track) {
      const { start, delay, count, path, volume } = cue;

      if (delay > cursor) {
        graph.push(`${silence},atrim=end_sample=${delay - cursor}[gap${i}]`);
        labels.push(`[gap${i}]`);
      }

      args.push(
        ...mediaOptions,
        "-ss",
        String(start / 48000),
        "-t",
        String(count / 48000 + 0.05),
        "-i",
        path,
      );
      const out = `[a${i}]`;
      graph.push(
        `[${i}:a:0]aresample=48000:async=1:first_pts=0:min_hard_comp=0.005,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${volume},apad=whole_len=${count},atrim=end_sample=${count},asetpts=N/SR/TB${out}`,
      );
      labels.push(out);
      cursor = delay + count;
      i++;
    }

    const output = `[track${lanes.length}]`;
    graph.push(`${labels.join("")}concat=n=${labels.length}:v=0:a=1,asetpts=N/SR/TB${output}`);
    lanes.push(output);
  }

  const input =
    lanes.length === 0 ? silence : `${lanes.join("")}amix=inputs=${lanes.length}:normalize=0,apad`;

  graph.push(`${input},atrim=end_sample=${mix.identity.total},asetpts=N/SR/TB[sound]`);
  yield* ffmpeg([
    ...args,
    "-filter_complex",
    graph.join(";"),
    "-map",
    "[sound]",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    "48000",
    "-movie_timescale",
    "48000",
    yield* ws.abs(file),
  ]);
});
