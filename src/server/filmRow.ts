import { Effect } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { deriveFilmRowWithRevision } from "../core/filmRow.ts";
import { FilmRowRequest } from "../core/filmRowSchema.ts";
import { workOn } from "../plan.ts";
import { planningAnswer } from "./planningAnswer.ts";
import { json, withId } from "./respond.ts";

export const filmRowRoutes = HttpRouter.addAll([
  json(
    "POST",
    "/api/item/film-row",
    withId((id) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.schemaBodyJson(FilmRowRequest);
        yield* workOn(id);

        return planningAnswer(yield* deriveFilmRowWithRevision(id, request));
      }),
    ),
  ),
]);
