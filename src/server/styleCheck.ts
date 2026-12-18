import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { StyleFrameChoice } from "../core/styleCheckSchema.ts";
import { chooseStyleFrame, styleCheckView } from "../core/styleCheckStore.ts";
import { json, withId } from "./respond.ts";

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
        const choice = yield* HttpServerRequest.schemaBodyJson(StyleFrameChoice);

        return yield* chooseStyleFrame(id, choice);
      }),
    ),
  ),
]);
