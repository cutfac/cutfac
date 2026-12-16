import { ByteSize, Effect, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { readPreview, savePreview } from "../core/videoPreview.ts";
import { VideoPreview } from "../core/videoPreviewSchema.ts";
import { json } from "./respond.ts";

const Video = { id: Schema.NonEmptyString, file: Schema.NonEmptyString };

const Query = Schema.Struct({
  ...Video,
  mtime: Schema.FiniteFromString,
  size: Schema.FiniteFromString,
});

const Save = Schema.Struct({
  ...Video,
  mtime: Schema.Finite,
  size: Schema.Finite,
  preview: VideoPreview,
});

export const previewRoutes = HttpRouter.addAll([
  json(
    "GET",
    "/api/item/preview",
    Effect.gen(function* () {
      const key = yield* HttpServerRequest.schemaSearchParams(Query);

      return Option.getOrNull(yield* readPreview(key));
    }),
  ),
  json(
    "POST",
    "/api/item/preview",
    Effect.gen(function* () {
      const { preview, ...key } = yield* HttpServerRequest.schemaBodyJson(Save).pipe(
        Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.mebibytes(1)),
      );

      return { saved: yield* savePreview(key, preview) };
    }),
  ),
]);
