import { Effect, Option, Ref, Schema, Semaphore } from "effect";

import { GPU_SEGMENT_BYTES, GPU_SEGMENT_TOO_LARGE } from "../gpuProtocol.ts";
import type { Composition } from "./composition.ts";
import { gpuSegmentMetadata } from "./compositionGpuProbe.ts";
import { CommandFailed } from "./errors.ts";
import { Workspace } from "./workspace.ts";

const positive = Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThan(0));

const video = {
  codec_type: Schema.Literal("video"),
  codec_name: Schema.Literal("h264"),
  codec_tag_string: Schema.Literal("avc1"),
  profile: Schema.NonEmptyString,
  level: Schema.Int.check(Schema.isGreaterThan(0)),
  width: Schema.Int,
  height: Schema.Int,
  sample_aspect_ratio: Schema.optionalKey(Schema.Literal("1:1")),
  field_order: Schema.Literal("progressive"),
  pix_fmt: Schema.Literal("yuv420p"),
  color_range: Schema.optionalKey(Schema.Literal("tv")),
  color_space: Schema.optionalKey(Schema.Literal("bt709")),
  color_primaries: Schema.optionalKey(Schema.Literal("bt709")),
  color_transfer: Schema.optionalKey(Schema.Literals(["bt709", "iec61966-2-1"])),
  chroma_location: Schema.optionalKey(Schema.String),
  has_b_frames: Schema.Literal(0),
  is_avc: Schema.Literal("true"),
  nal_length_size: Schema.Literal("4"),
  extradata_size: Schema.Int.check(Schema.isGreaterThan(0)),
  extradata_hash: Schema.String.check(Schema.isPattern(/^SHA256:[a-f0-9]{64}$/)),
  start_pts: Schema.Literal(0),
  time_base: Schema.String.check(Schema.isPattern(/^1\/[1-9]\d{0,9}$/)),
  duration_ts: Schema.Int,
  nb_frames: positive,
  nb_read_frames: positive,
};

const packet = {
  pts: Schema.Int,
  dts: Schema.Int,
  duration: Schema.Int.check(Schema.isGreaterThan(0)),
  flags: Schema.String.check(Schema.isPattern(/^[K_]_+$/)),
  pos: positive,
  size: positive,
};

const entries = [
  `stream=${Object.keys(video).join(",")}`,
  `packet=${Object.keys(packet).join(",")}`,
  "stream_side_data=side_data_type",
  "packet_side_data=side_data_type",
].join(":");

const noSideData = { side_data_list: Schema.optionalKey(Schema.Tuple([])) };

const metadata = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      streams: Schema.Tuple([Schema.Struct({ ...video, ...noSideData })]),
      packets: Schema.Array(Schema.Struct({ ...packet, ...noSideData })),
    }),
  ),
);

// The first two unsigned Exp-Golomb values in a slice are first_mb_in_slice and slice_type.
function slice(view: DataView, start: number, end: number, idr: boolean) {
  let bit = start * 8;
  const at = (i: number) => (view.getUint8(i >> 3) >> (7 - (i & 7))) & 1;

  const read = () => {
    const prefix = bit;

    while (bit < end * 8 && bit - prefix < 16 && at(bit) === 0) bit++;
    const zeros = bit - prefix;
    bit++;

    if (zeros > 15 || bit + zeros >= end * 8) return -1;
    let value = 1;

    for (let i = 0; i < zeros; i++) value = 2 * value + at(bit++);

    return value - 1;
  };

  const first = read();
  const type = read();

  return type === 2 || type === 7 || (!idr && (type === 0 || type === 5)) ? first : -1;
}

// A sync-sample flag alone does not prove IDR startup. avc1 keeps SPS/PPS in avcC, not in-band.
function picture(view: DataView, pos: number, end: number, key: boolean) {
  let last = -1;

  while (pos < end) {
    if (pos + 5 > end) return false;
    const size = view.getUint32(pos);
    const header = view.getUint8(pos + 4);
    const type = header & 31;
    const until = pos + 4 + size;

    if (size < 2 || until > end || (header & 128) !== 0) return false;

    if (type === 1 || type === 5) {
      if ((type === 5) !== key || (key && (header & 96) === 0)) return false;
      const first = slice(view, pos + 5, until, key);

      if (first <= last || (last === -1 && first !== 0)) return false;
      last = first;
    } else if (type !== 6 && type !== 9 && type !== 12) return false;
    pos = until;
  }

  return last !== -1;
}

const validations = Semaphore.makeUnsafe(2);

const signatures = Ref.makeUnsafe(new Map<string, string>());

const encodeSignature = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

const mismatch = (reason: string) => new CommandFailed({ message: `Export mismatch: ${reason}` });

export const inspectGpuSegment = Effect.fn("composition.inspectGpuSegment")(
  function* (film: Composition, frames: number, file: string) {
    const ws = yield* Workspace;
    const path = yield* ws.regularFile(file);
    const { size } = yield* ws.stat(file);

    if (size > GPU_SEGMENT_BYTES)
      return yield* new CommandFailed({ message: GPU_SEGMENT_TOO_LARGE });

    if (size < 12 || !Number.isInteger(frames) || frames < 1 || frames > 3 * 120)
      return yield* mismatch("Invalid GPU segment size or frame count.");

    const { num, den } = film.fps;
    const digest = yield* ws.digest(file);
    const key = `${digest}:${film.width}x${film.height}:${num}/${den}:${frames}`;
    const known = (yield* Ref.get(signatures)).get(key);

    if (known !== undefined) return known;
    const result = metadata(yield* gpuSegmentMetadata(path, frames, entries));

    if (Option.isNone(result))
      return yield* mismatch("Expected one progressive H.264 yuv420p video without reordering.");

    const {
      streams: [stream],
      packets,
    } = result.value;

    const { time_base, duration_ts, nb_frames, nb_read_frames, ...codec } = stream;

    if (
      codec.width !== film.width ||
      codec.height !== film.height ||
      nb_frames !== frames ||
      nb_read_frames !== frames ||
      packets.length !== frames
    )
      return yield* mismatch(`Expected ${frames} GPU frames at ${film.width}×${film.height}.`);

    const bytes = yield* ws.peekBytes(path, size);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const scale = Number(time_base.slice(2));
    const ticks = (den * scale) / num;
    // WebCodecs timestamps round to microseconds; MP4 may round again on a different clock.
    const tolerance = Math.min(ticks / 100, 0.500001 + scale / 1_000_000);
    let end = 0;
    let offset = 0;

    for (const [index, sample] of packets.entries()) {
      const keyFrame = sample.flags.startsWith("K");

      if (
        sample.pts !== sample.dts ||
        sample.pts !== end ||
        Math.abs(sample.pts - index * ticks) > tolerance ||
        (index === frames - 1 && Math.abs(sample.duration - ticks) > tolerance) ||
        (index === 0 && !keyFrame) ||
        sample.pos < offset ||
        sample.pos + sample.size > view.byteLength ||
        !picture(view, sample.pos, sample.pos + sample.size, keyFrame)
      )
        return yield* mismatch(`Invalid H.264 picture or timestamp at GPU frame ${index}.`);
      offset = sample.pos + sample.size;
      end = sample.pts + sample.duration;
    }

    if (duration_ts !== end || bytes.length !== size || (yield* ws.digest(file)) !== digest)
      return yield* mismatch("Incomplete or changed GPU segment.");

    const signature = yield* encodeSignature(codec).pipe(
      Effect.mapError(() => mismatch("Invalid GPU codec parameters.")),
    );

    yield* Ref.update(signatures, (cache) => {
      if (cache.size >= 4096) cache.clear();
      cache.set(key, signature);

      return cache;
    });

    return signature;
  },
  validations.withPermits(1),
  Effect.catchTag("WorkspaceError", (error) => Effect.fail(mismatch(error.message))),
);
