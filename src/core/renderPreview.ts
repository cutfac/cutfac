import { Effect, Option } from "effect";
import { Base64 } from "effect/encoding";

import { newUuid } from "./crypto.ts";
import { getItem } from "./items.ts";
import { probe } from "./media.ts";
import { runChecked } from "./process.ts";
import { readPreview, savePreview } from "./videoPreview.ts";
import { FRAME_HEIGHT, JPEG_PREFIX, POSTER_EDGE, PREVIEW_FRAMES } from "./videoPreviewSchema.ts";
import { Workspace } from "./workspace.ts";
import { STATE_DIR } from "./workspaceRoot.ts";

const extract = Effect.fn("renderPreview.extract")(function* (id: string, output: string) {
  const ws = yield* Workspace;
  const item = yield* getItem(id);

  const media = item.media.find(
    ({ kind, name }) => kind === "video" && (output === name || output === `${item.dir}/${name}`),
  );

  if (media === undefined) return;

  const key = { id, file: media.name, mtime: media.mtime, size: media.size };

  if (Option.isSome(yield* readPreview(key))) return;

  const input = yield* ws.abs(`${item.dir}/${media.name}`);
  const { width, height, duration, fps } = yield* probe(input);

  if (duration <= 0 || width <= 0 || height <= 0) return;

  const dir = `${STATE_DIR}/previews/.${yield* newUuid}`;

  const claimed = yield* Effect.acquireRelease(ws.claimFolder(dir), (created) =>
    created ? Effect.ignore(ws.remove(dir)) : Effect.void,
  );

  if (!claimed) return;

  const poster = `scale=${POSTER_EDGE}:${POSTER_EDGE}:force_original_aspect_ratio=decrease`;
  const strip = `fps=${PREVIEW_FRAMES}/${duration},scale=${2 * FRAME_HEIGHT}:${FRAME_HEIGHT}:force_original_aspect_ratio=decrease`;

  yield* runChecked(
    "ffmpeg",
    [
      "-nostdin",
      "-v",
      "error",
      "-filter_threads",
      "1",
      "-threads",
      "2",
      "-i",
      input,
      "-an",
      "-vf",
      poster,
      "-frames:v",
      "1",
      "-q:v",
      "4",
      "-update",
      "1",
      "poster.jpg",
      "-an",
      "-vf",
      strip,
      "-frames:v",
      String(PREVIEW_FRAMES),
      "-q:v",
      "5",
      "%d.jpg",
    ],
    { cwd: yield* ws.abs(dir) },
  );

  const jpeg = Effect.fnUntraced(function* (name: string) {
    const path = yield* ws.abs(`${dir}/${name}.jpg`);

    return JPEG_PREFIX + Base64.encode(yield* ws.peekBytes(path, 256 * 1024));
  });

  const frames = yield* Effect.forEach(
    Array.from({ length: PREVIEW_FRAMES }, (_, index) => String(index + 1)),
    (name) => jpeg(name),
    { concurrency: 4 },
  );

  yield* savePreview(key, {
    width,
    height,
    duration,
    ...(fps > 0 && { fps }),
    poster: yield* jpeg("poster"),
    frames,
  });
});

// The open editor normally saves its own frames first. Only fill a missing preview.
export const prepareRenderPreview = (id: string, output: string) =>
  extract(id, output).pipe(
    Effect.scoped,
    Effect.timeout("30 seconds"),
    Effect.ignore,
    Effect.delay("1500 millis"),
  );
