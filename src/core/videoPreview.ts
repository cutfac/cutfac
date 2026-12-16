import { Effect, Option, Schema } from "effect";

import { NotFound } from "./errors.ts";
import { fileKey } from "./fileName.ts";
import { getItem } from "./items.ts";
import { VideoPreview } from "./videoPreviewSchema.ts";
import { type FileStat, Workspace } from "./workspace.ts";
import { STATE_DIR } from "./workspaceRoot.ts";

const CACHE = `${STATE_DIR}/previews`;

const cachePath = (path: string) => `${CACHE}/${fileKey(path)}.json`;

const Cached = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    path: Schema.String,
    mtime: Schema.Finite,
    size: Schema.Finite,
    preview: VideoPreview,
  }),
);

const decode = Schema.decodeUnknownOption(Cached);

export interface PreviewKey extends FileStat {
  readonly id: string;
  readonly file: string;
}

const current = (a: FileStat, b: FileStat) => a.size === b.size && a.mtime === b.mtime;

const source = Effect.fnUntraced(function* (key: PreviewKey) {
  const item = yield* getItem(key.id);
  const media = item.media.find((entry) => entry.kind === "video" && entry.name === key.file);

  if (media === undefined) return yield* new NotFound({ message: "Video not found" });

  return current(media, key) ? Option.some(`${item.dir}/${media.name}`) : Option.none<string>();
});

export const readPreview = Effect.fn("videoPreview.read")(function* (key: PreviewKey) {
  const ws = yield* Workspace;
  const path = yield* source(key);

  if (Option.isNone(path)) return Option.none<VideoPreview>();

  const file = yield* ws.abs(cachePath(path.value));
  const text = yield* Effect.option(ws.peekText(file, 1024 * 1024));
  const cached = Option.flatMap(text, decode);

  return Option.map(
    Option.filter(cached, (entry) => entry.path === path.value && current(entry, key)),
    (entry) => entry.preview,
  );
});

export const savePreview = Effect.fn("videoPreview.save")(function* (
  key: PreviewKey,
  preview: VideoPreview,
) {
  const ws = yield* Workspace;
  const path = yield* source(key);

  if (Option.isNone(path)) return false;

  const file = cachePath(path.value);

  const text = yield* Schema.encodeEffect(Cached)({
    version: 1,
    path: path.value,
    mtime: key.mtime,
    size: key.size,
    preview,
  });

  return yield* ws.exclusive(
    file,
    Effect.gen(function* () {
      if (!current(yield* ws.stat(path.value), key)) return false;

      yield* ws.writeText(file, text);

      return true;
    }),
  );
});
