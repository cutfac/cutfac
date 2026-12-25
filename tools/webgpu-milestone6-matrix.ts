import { Effect, Schema } from "effect";

import { ffmpeg } from "../src/core/media.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { failure } from "./render-parity-error.ts";

const sources = [
  { file: "matrix-turn.mov", codec: "h264", encoder: "libx264", startMs: 0 },
  { file: "matrix-delay.webm", codec: "vp9", encoder: "libvpx-vp9", startMs: 250 },
  { file: "matrix-native.webm", codec: "vp8", encoder: "libvpx", startMs: 0 },
] as const;

const chart = [
  "drawbox=x=120:y=0:w=120:h=80:color=lime:t=fill",
  "drawbox=x=0:y=80:w=120:h=80:color=blue:t=fill",
  "drawbox=x=120:y=80:w=120:h=80:color=yellow:t=fill",
  "drawbox=x=0:y=64:w=240:h=32:color=black:t=fill",
  ...Array.from(
    { length: 4 },
    (_, i) =>
      `drawbox=x=${60 * i}:y=64:w=60:h=32:color=white:t=fill:enable='mod(floor(n/${2 ** i}),2)'`,
  ),
].join(",");

const probe = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      streams: Schema.Array(
        Schema.Struct({
          codec_name: Schema.String,
          width: Schema.Int,
          height: Schema.Int,
          sample_aspect_ratio: Schema.String,
          side_data_list: Schema.optionalKey(
            Schema.Array(Schema.Struct({ rotation: Schema.optionalKey(Schema.Int) })),
          ),
        }),
      ),
      frames: Schema.Array(Schema.Struct({ pts_time: Schema.FiniteFromString })),
    }),
  ),
);

export const seedMatrix = Effect.fn("milestone6.seedMatrix")(function* (dir: string) {
  const ws = yield* Workspace;
  yield* ws.safeDirectory(dir);

  for (const { file, codec, encoder, startMs } of sources) {
    const turn = codec === "h264";
    const path = `${dir}/${file}`;

    if (!(yield* ws.claimFile(path))) return yield* failure(`Matrix asset already exists: ${file}`);
    const output = yield* ws.regularFile(path);
    yield* ffmpeg([
      ...(turn ? ["-noautorotate", "-display_rotation:v:0", "-90"] : []),
      "-f",
      "lavfi",
      "-i",
      "color=red:size=240x160:rate=10:duration=1.2",
      "-vf",
      turn ? `${chart},setsar=4/3` : chart,
      "-fps_mode",
      "passthrough",
      "-c:v",
      encoder,
      "-g",
      "6",
      "-output_ts_offset",
      String(startMs / 1000),
      output,
    ]);

    const { streams, frames } = yield* runChecked("ffprobe", [
      "-v",
      "error",
      "-of",
      "json",
      "-show_entries",
      "stream=width,height,codec_name,sample_aspect_ratio:stream_side_data=rotation:frame=pts_time",
      output,
    ]).pipe(Effect.flatMap(probe));

    const [video] = streams;
    const angle = video?.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? 0;

    if (
      streams.length !== 1 ||
      video?.codec_name !== codec ||
      video.width !== 240 ||
      video.height !== 160 ||
      video.sample_aspect_ratio !== (turn ? "4:3" : "1:1") ||
      angle !== (turn ? -90 : 0) ||
      frames.length !== 12 ||
      frames.some(({ pts_time }, i) => pts_time !== (startMs + i * 100) / 1000)
    )
      return yield* failure(`${file}: unexpected codec, display transform or source PTS`);
  }
});
