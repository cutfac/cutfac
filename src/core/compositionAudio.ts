import { Effect } from "effect";

import {
  sampleAt,
  sourceAt,
  type Composition,
  type FrameRange,
  type Track,
  type Samples,
  type SceneFrame,
  type TimelineFrame,
  type Frames,
} from "./composition.ts";
import type { Assets, Part } from "./compositionEncode.ts";
import { probeSource } from "./compositionSource.ts";
import { ffmpeg, mediaOptions } from "./media.ts";
import { Workspace } from "./workspace.ts";

/** Input seeking near the start drops the first AAC frame (up to 2048 samples at 24 kHz). */
const TRIM_AFTER_DECODE = 2048;

interface Cue {
  readonly path: string;
  readonly digest: string;
  readonly volume: number;
  readonly speed: number;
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
    const start = sample(sourceAt(track, offset));
    const delay = sample(from) - first;
    const count = sample(until) - sample(from);
    const speed = track.speed ?? 1;
    const volume = track.volume ?? 1;
    const last = lane.at(-1);

    if (
      last !== undefined &&
      last.digest === file.digest &&
      last.speed === speed &&
      last.volume === volume &&
      last.delay + last.count === delay &&
      Math.abs(last.start + last.count * speed - start) <= 1
    ) {
      lane[lane.length - 1] = { ...last, count: last.count + count };

      return;
    }

    lane.push({
      digest: file.digest,
      path: file.path,
      volume,
      start,
      delay,
      count,
      speed,
    });
  };

  add(music, film.music, range.from, range.from, range.until);

  for (const { shot, from, until } of parts) {
    add(clips, shot.scene.clipAudio ?? shot.scene.video, from, shot.from + from, shot.from + until);
    add(voices, shot.scene.audio, from, shot.from + from, shot.from + until);
  }

  const tracks = [music, clips, voices].filter((lane) => lane.length > 0);

  const identity = {
    clock: "pts-48k-v3",
    total,
    tracks: tracks.map((lane) =>
      lane.map(({ digest, volume, start, delay, count, speed }) => ({
        ...(speed !== 1 && { speed }),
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
      const { start, delay, count, path, volume, speed } = cue;
      const { audioChannels } = yield* probeSource(path, cue.digest);

      const tempo =
        speed === 1
          ? ""
          : speed > 2 || speed < 0.5
            ? `atempo=${Math.sqrt(speed)},atempo=${Math.sqrt(speed)},`
            : `atempo=${speed},`;

      if (delay > cursor) {
        graph.push(`${silence},atrim=end_sample=${delay - cursor}[gap${i}]`);
        labels.push(`[gap${i}]`);
      }

      const unseeked = start < TRIM_AFTER_DECODE;
      args.push(
        ...mediaOptions,
        ...(unseeked ? [] : ["-ss", String(start / 48000)]),
        "-t",
        String(((unseeked ? start : 0) + count * speed) / 48000 + 0.05),
        "-i",
        path,
      );
      const out = `[a${i}]`;
      const trim = unseeked ? `,atrim=start_sample=${start},asetpts=PTS-STARTPTS` : "";
      const upmix = audioChannels === 1 ? "pan=stereo|c0=c0|c1=c0," : "";
      graph.push(
        `[${i}:a:0]aresample=48000:async=1:first_pts=0:min_hard_comp=0.005${trim},${upmix}aformat=sample_fmts=fltp:channel_layouts=stereo,${tempo}volume=${volume},apad=whole_len=${count},atrim=end_sample=${count},asetpts=N/SR/TB${out}`,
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
