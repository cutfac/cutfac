import { Effect } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { deriveFilmRow } from "../core/filmRow.ts";
import { FilmRowRequest } from "../core/filmRowSchema.ts";
import { workOn } from "../plan.ts";
import { json, withId } from "./respond.ts";

export const filmRowRoutes = HttpRouter.addAll([
  json(
    "POST",
    "/api/item/film-row",
    withId((id) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.schemaBodyJson(FilmRowRequest);
        yield* workOn(id);

        return yield* deriveFilmRow(id, request);
      }),
    ),
  ),
]);
