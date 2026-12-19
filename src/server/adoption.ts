import { Effect } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { previewAdoption } from "../core/adoption.ts";
import { AdoptionPreviewRequest } from "../core/adoptionSchema.ts";
import { json, withId } from "./respond.ts";

export const adoptionRoutes = HttpRouter.addAll([
  json(
    "POST",
    "/api/item/adopt/preview",
    withId((id) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.schemaBodyJson(AdoptionPreviewRequest);

        return yield* previewAdoption(id, request);
      }),
    ),
  ),
]);
