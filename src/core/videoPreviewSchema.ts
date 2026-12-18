import { Option, Schema } from "effect";

import { previewJpeg } from "./renderProgress.ts";

export const PREVIEW_FRAMES = 16;

export const POSTER_EDGE = 480;

export const SCRUB_GRID = { columns: 6, rows: 5, seconds: 2, edge: 352 } as const;

export const SCRUB_OVERVIEW = { columns: 12, rows: 10, seconds: 12, edge: 224 } as const;

export const ScrubRequest = Schema.Struct({
  src: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
  stamp: Schema.NonEmptyString.check(Schema.isMaxLength(192)),
  overview: Schema.optionalKey(Schema.Literal(true)),
  page: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 86400 })),
});

export type ScrubRequest = typeof ScrubRequest.Type;

export const mediaStamp = (media: { size: number; mtime: number }) =>
  `file-${media.size}-${media.mtime}`;

export const FRAME_HEIGHT = 112;

export const JPEG_PREFIX = "data:image/jpeg;base64,";

const jpeg = (limit: number) =>
  Schema.String.check(
    Schema.isMaxLength(limit),
    Schema.makeFilter(
      (value: string) =>
        value.startsWith(JPEG_PREFIX) &&
        Option.isSome(previewJpeg(value.slice(JPEG_PREFIX.length))),
    ),
  );

export const VideoPreview = Schema.Struct({
  width: Schema.Int.check(Schema.isGreaterThan(0)),
  height: Schema.Int.check(Schema.isGreaterThan(0)),
  duration: Schema.Finite.check(Schema.isGreaterThan(0)),
  fps: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
  poster: jpeg(256 * 1024),
  frames: Schema.Array(jpeg(32 * 1024)).check(
    Schema.isMinLength(PREVIEW_FRAMES),
    Schema.isMaxLength(PREVIEW_FRAMES),
  ),
});

export type VideoPreview = typeof VideoPreview.Type;
