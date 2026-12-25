import { availableParallelism } from "node:os";

import { Effect, Option } from "effect";

import { captionPixels } from "./caption.ts";
import {
  captionKey,
  type Caption,
  type Composition,
  type SceneFrame,
  type Scene,
  type Shot,
  type Visual,
  placement,
  sourceAt,
  pictureAt,
  secondsAt,
  usesGpuFeatures,
  sceneUsesGpuFeatures,
} from "./composition.ts";
import {
  layerMotion,
  motionCommands,
  overlayName,
  sendcmdFilter,
  type LayerMotion,
} from "./compositionMotion.ts";
import { probeSource } from "./compositionSource.ts";
import { sha256 } from "./crypto.ts";
import { CommandFailed } from "./errors.ts";
import { HDR_LUT_VERSION, hdrFilter, hdrLut, hdrSource } from "./hdrLut.ts";
import { ffmpeg, mediaOptions } from "./media.ts";
import { Workspace } from "./workspace.ts";

export interface Source {
  readonly path: string;
  readonly digest: string;
  readonly audio: boolean;
  readonly duration: number;
  readonly start: number;
}

export type Assets = ReadonlyMap<string, Source>;

export interface Part {
  readonly from: SceneFrame;
  readonly until: SceneFrame;
  readonly shot: Shot;
}

export const filterThreads = Math.max(2, Math.min(4, Math.floor(availableParallelism() / 3)));

export const ENCODE_REVISION = `8.lut${HDR_LUT_VERSION}`;

const tags = "setparams=range=limited:colorspace=bt709:color_primaries=bt709:color_trc=bt709";

const outputColors = "out_color_matrix=bt709:out_range=tv";

const paint = (color: string) => color.replace("#", "0x");

const label = (i: number) => `[v${i}]`;

function layerFilters(
  layer: Visual,
  scene: Scene,
  motion: LayerMotion,
  index: number,
  start: SceneFrame,
  input: string,
  main: string,
) {
  const { from, until } = placement(layer, scene.frames);
  const alpha = layer.opacity ?? 1;
  const size = layer.kind === "image" ? `scale=${layer.width}:${layer.height}:flags=bicubic,` : "";
  const opacity = alpha === 1 ? "" : `colorchannelmixer=aa=${alpha},`;
  const filter = motion.steps.length > 0 ? overlayName(index) : "overlay";

  return [
    `${input}${size}format=rgba,${opacity}scale=iw:ih:${outputColors},format=yuva444p[l${index}]`,
    `${main}[l${index}]${filter}=format=yuv444:x=${motion.x}:y=${motion.y}:enable='between(n,${from - start},${until - 1 - start})'${label(index + 1)}`,
  ];
}

const raster = Effect.fnUntraced(function* (layer: Caption, width: number, dir: string) {
  const ws = yield* Workspace;
  const key = yield* sha256(captionKey(layer, width));
  const file = `${dir}/${key}.png`;

  return yield* ws.exclusive(
    "raster:" + key.slice(0, 2),
    Effect.gen(function* () {
      if (!(yield* ws.exists(file))) yield* ws.writeBytes(file, yield* captionPixels(layer, width));

      return yield* ws.abs(file);
    }),
  );
});

export const encodePart = Effect.fn("composition.encodePart")(function* (
  film: Composition,
  part: Part,
  assets: Assets,
  dir: string,
  destination: string,
) {
  const ws = yield* Workspace;
  const { scene } = part.shot;

  if (usesGpuFeatures(film) || sceneUsesGpuFeatures(scene))
    return yield* new CommandFailed({
      message: "GPU features cannot be encoded as CPU segments. Export the film in Cutfac Desktop.",
    });

  const { num, den } = film.fps;
  const rate = `${num}/${den}`;

  const args = [
    "-nostdin",
    "-filter_complex_threads",
    scene.video !== undefined ? String(filterThreads) : "2",
  ];

  const graph: string[] = [];
  const size = `${film.width}x${film.height}`;
  let inputs = 0;
  const { video } = scene;

  const placed = scene.layers.map((layer, index) => ({
    layer,
    index,
    motion: layerMotion(layer, scene, part.from, part.until, film.width),
  }));

  const commands = placed.flatMap(({ index, motion }) =>
    motionCommands(index, part.from, motion.steps, film.fps),
  );

  if (video === undefined) {
    graph.push(
      `color=c=${paint(scene.background)}:s=${size}:r=${rate},trim=end_frame=1,format=rgba,scale=iw:ih:${outputColors},format=yuv444p,tpad=stop_mode=clone:stop=${part.until - part.from - 1}${label(0)}`,
    );
  } else {
    const source = assets.get(video.src);

    if (source === undefined) return yield* new CommandFailed({ message: `Missing ${video.src}` });
    const at = pictureAt(video, part.from);
    const fraction = Math.max(0, sourceAt(video, part.from) - at);
    const speed = video.speed ?? 1;
    const seek = Math.max(0, Math.min(at - 1, Math.floor(((source.duration - 1) * num) / den)));
    const start = secondsAt(film.fps, seek);
    // Preserve the source time base through fps. Rebasing at a cut changes half-frame ties.
    args.push(
      "-copyts",
      "-start_at_zero",
      ...mediaOptions,
      "-noaccurate_seek",
      "-ss",
      String(start),
      "-i",
      source.path,
    );
    inputs++;
    const head = seek === 0 || start <= source.start ? ":start_time=0" : "";
    const count = part.until - part.from;
    const needed = speed === 1 ? count : Math.ceil(fraction + count * speed) + 2;

    // Map source frame n to the first output tick that can show it, including fractional in-points.
    const clock =
      speed === 1
        ? "setpts=PTS-STARTPTS"
        : `setpts=ceil((PTS-STARTPTS-${fraction})/${speed}-0.0000001),fps=${rate}:start_time=0:round=up,trim=end_frame=${count}`;

    const info = yield* probeSource(source.path, source.digest);
    const hdrInput = hdrSource(info.color);

    const hdr = Option.isSome(hdrInput)
      ? `${hdrFilter(yield* hdrLut(dir, hdrInput.value), hdrInput.value)},`
      : "";

    graph.push(
      `[0:v:0]fps=${rate}${head}:round=up,tpad=stop_mode=clone:stop=${at - seek + needed},trim=start_pts=${at}:end_pts=${at + needed},${clock},${hdr}scale=${film.width}:${film.height}:force_original_aspect_ratio=increase:flags=bicubic:${outputColors},crop=${film.width}:${film.height},setsar=1${label(0)}`,
    );
  }

  if (commands.length > 0) {
    const file = `${dir}/motion.cmd`;
    yield* ws.writeText(file, commands.join(";"));
    graph.push(`${label(0)}${sendcmdFilter(yield* ws.abs(file))}[motion]`);
  }

  for (const { layer, index: i, motion } of placed) {
    const main = i === 0 && commands.length > 0 ? "[motion]" : label(i);

    if (layer.kind === "box") {
      graph.push(
        ...layerFilters(
          layer,
          scene,
          motion,
          i,
          part.from,
          `color=c=${paint(layer.color)}:s=${layer.width}x${layer.height}:r=${rate},trim=end_frame=1,`,
          main,
        ),
      );
      continue;
    }

    if (layer.kind === "scene3d")
      return yield* new CommandFailed({ message: "Render 3D layers in Cutfac Desktop." });

    const image =
      layer.kind === "text" ? yield* raster(layer, film.width, dir) : assets.get(layer.src)?.path;

    if (image === undefined)
      return yield* new CommandFailed({ message: `Missing image for ${layer.id}` });
    args.push(...mediaOptions, "-i", image);
    graph.push(...layerFilters(layer, scene, motion, i, part.from, `[${inputs++}:v:0]`, main));
  }

  const start = scene.fadeIn ?? 0;
  const end = scene.fadeOut ?? 0;

  const left = scene.fadeInOffset ?? 0;
  const right = scene.fadeOutOffset ?? 0;
  const zero = Math.max(left, end - scene.frames + 1 - right, 0);

  const fadeIn =
    start > left + part.from
      ? `fade=in:st=${secondsAt(film.fps, zero - left)}:d=${secondsAt(film.fps, start)},`
      : "";

  const fadeOut =
    end > 0 && part.until > scene.frames + right - end
      ? `fade=out:st=${secondsAt(film.fps, zero + scene.frames + right - end - 1)}:d=${secondsAt(film.fps, end)},`
      : "";

  const fades = fadeIn + fadeOut;

  // The preview fades clipped RGB. A YUV fade scales out-of-gamut values first and comes out brighter.
  const rgb =
    "scale=in_color_matrix=bt709:in_range=tv:flags=accurate_rnd+full_chroma_int,format=gbrp";

  const yuv =
    "scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p";

  const source = label(scene.layers.length);
  const count = part.until - part.from;
  const fadeInEnd = Math.min(count, Math.max(0, start - left - part.from));

  const fadeOutStart = Math.min(count, Math.max(0, scene.frames + right - end - part.from));

  if (fades === "" || fadeInEnd >= fadeOutStart) {
    const phase =
      fades !== ""
        ? `setpts=PTS+${zero + part.from},${rgb},${fades}${yuv},setpts=PTS-STARTPTS,`
        : "";

    graph.push(`${source}${phase}format=yuv420p,${tags}[out]`);
  } else {
    const branches = [
      ...(fadeInEnd > 0
        ? [
            `trim=start_frame=0:end_frame=${fadeInEnd},setpts=PTS-STARTPTS+${zero + part.from},${rgb},${fadeIn}${yuv},setpts=PTS-STARTPTS,format=yuv420p`,
          ]
        : []),
      `trim=start_frame=${fadeInEnd}:end_frame=${fadeOutStart},setpts=PTS-STARTPTS,format=yuv420p`,
      ...(fadeOutStart < count
        ? [
            `trim=start_frame=${fadeOutStart}:end_frame=${count},setpts=PTS-STARTPTS+${zero + part.from + fadeOutStart},${rgb},${fadeOut}${yuv},setpts=PTS-STARTPTS,format=yuv420p`,
          ]
        : []),
    ];

    graph.push(
      `${source}split=${branches.length}${branches.map((_, index) => `[s${index}]`).join("")}`,
    );

    for (const [index, branch] of branches.entries()) graph.push(`[s${index}]${branch}[f${index}]`);

    graph.push(
      `${branches.map((_, index) => `[f${index}]`).join("")}concat=n=${branches.length}:v=1:a=0,format=yuv420p,${tags}[out]`,
    );
  }

  yield* ffmpeg([
    ...args,
    "-filter_complex",
    graph.join(";"),
    "-map",
    "[out]",
    "-an",
    "-frames:v",
    String(part.until - part.from),
    "-r",
    rate,
    "-video_track_timescale",
    String(num),
    "-c:v",
    "libx264",
    "-crf",
    "18",
    "-preset",
    "veryfast",
    "-threads",
    "3",
    "-bf",
    "0",
    "-pix_fmt",
    "yuv420p",
    "-color_range",
    "tv",
    "-colorspace",
    "bt709",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    yield* ws.abs(destination),
  ]);
});

export const assembleParts = Effect.fn("composition.assembleParts")(function* (
  film: Composition,
  revision: string,
  audio: string,
  files: readonly string[],
  dir: string,
) {
  const ws = yield* Workspace;
  const out = `${dir}/complete.mp4`;
  const gpu = usesGpuFeatures(film);

  if (gpu) {
    if (files.length === 0 || files.some((file) => !/^[\w-]+\.mp4$/.test(file)))
      return yield* new CommandFailed({
        message: "Export mismatch: expected GPU video segments.",
      });

    yield* Effect.forEach(new Set(files), (file) => ws.regularFile(`${dir}/${file}`), {
      concurrency: 8,
      discard: true,
    });
  }

  const list = `${dir}/join.txt`;
  yield* ws.writeText(list, files.map((file) => `file ${file}\n`).join(""));
  const { num, den } = film.fps;
  const sound = `${dir}/${audio}`;

  // Browser MP4s can use a microsecond clock. Give setts one tick per frame before rescaling.
  const timestamps = gpu
    ? ["-r:v", `${num}/${den}`, "-bsf:v", "setts=pts=N:dts=N:duration=1"]
    : ["-bsf:v", `setts=pts=N*${den}:dts=N*${den}:duration=${den}:time_base=1/${num}`];

  yield* ffmpeg([
    "-nostdin",
    "-f",
    "concat",
    "-safe",
    "1",
    // GPU segments share an avcC. Annex B conversion would insert headers into their packets.
    ...(gpu
      ? [
          "-xerror",
          "-auto_convert",
          "0",
          "-protocol_whitelist",
          "file",
          "-format_whitelist",
          "concat,mov",
        ]
      : []),
    "-i",
    yield* ws.abs(list),
    ...(gpu ? ["-protocol_whitelist", "file", "-f", "mov"] : []),
    "-i",
    gpu ? yield* ws.regularFile(sound) : yield* ws.abs(sound),
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    "-metadata",
    `comment=Cutfac ${revision}`,
    "-movie_timescale",
    "48000",
    "-c",
    "copy",
    ...timestamps,
    "-video_track_timescale",
    String(num),
    "-movflags",
    // A browser can signal only the matrix and range in MP4, not the AVC bitstream.
    gpu ? "+faststart+write_colr" : "+faststart",
    yield* ws.abs(out),
  ]);

  return out;
});
