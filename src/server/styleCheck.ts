import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { IfMatch } from "../core/itemRevision.ts";
import { StyleFrameChoice } from "../core/styleCheckSchema.ts";
import { chooseStyleFrame, styleCheckView } from "../core/styleCheckStore.ts";
import { json, withId } from "./respond.ts";

/** The choice, and the revisions of the item, saved check (`style`) and film it was made on. */
const FrameBody = Schema.Struct({ ...StyleFrameChoice.fields, ifMatch: Schema.optional(IfMatch) });

const ViewQuery = Schema.Struct({
  id: Schema.NonEmptyString,
  production: Schema.NonEmptyString,
});

export const styleCheckRoutes = HttpRouter.addAll([
  json(
    "GET",
    "/api/item/style-check",
    Effect.gen(function* () {
      const { id, production } = yield* HttpServerRequest.schemaSearchParams(ViewQuery);

      return yield* styleCheckView(id, production);
    }),
  ),
  json(
    "POST",
    "/api/item/style-check/frame",
    withId((id) =>
      Effect.gen(function* () {
        const { ifMatch, ...choice } = yield* HttpServerRequest.schemaBodyJson(FrameBody);

        return yield* chooseStyleFrame(id, choice, ifMatch);
      }),
    ),
  ),
]);
