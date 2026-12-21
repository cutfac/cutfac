import { ByteSize, Effect } from "effect";
import { HttpRouter, HttpServerRequest, Multipart } from "effect/http";

import { InvalidRequest } from "../core/errors.ts";
import { MAX_FRAME_BYTES, stagePointerFrame } from "../core/pointerFrames.ts";
import { json } from "./respond.ts";
import { isMultipart, MediaForm } from "./uploads.ts";

export const pointerFrameRoutes = HttpRouter.addAll([
  json(
    "POST",
    "/api/pointer-frame",
    Effect.gen(function* () {
      if (!isMultipart(yield* HttpServerRequest.HttpServerRequest)) {
        return yield* new InvalidRequest({ message: "Send one JPEG frame of at most 256 KB" });
      }

      const { file } = yield* HttpServerRequest.schemaBodyMultipart(MediaForm, {
        onExcessProperty: "error",
      }).pipe(
        // Effect counts the part headers toward MaxFileSize.
        Effect.provideService(Multipart.MaxFileSize, ByteSize.bytes(MAX_FRAME_BYTES + 16 * 1024)),
        Effect.catchTag("MultipartError", () =>
          Effect.fail(new InvalidRequest({ message: "Send one JPEG frame of at most 256 KB" })),
        ),
      );

      return { frame: yield* stagePointerFrame(file.path) };
    }),
  ),
]);
