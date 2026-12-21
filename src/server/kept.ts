import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { IfMatch } from "../core/itemRevision.ts";
import { getItem } from "../core/items.ts";
import { KeptChange } from "../core/keptPointers.ts";
import { changeKept } from "../core/keptStore.ts";
import { itemDetail } from "./items.ts";
import { json, withId } from "./respond.ts";

/** The revisions a kept change was made from, sent beside the change in the same body. */
const Guard = Schema.Struct({ ifMatch: Schema.optional(IfMatch) });

export const keptRoutes = HttpRouter.addAll([
  json(
    "POST",
    "/api/item/kept",
    withId((id) =>
      Effect.gen(function* () {
        const change = yield* HttpServerRequest.schemaBodyJson(KeptChange);
        const { ifMatch } = yield* HttpServerRequest.schemaBodyJson(Guard);
        yield* changeKept(id, change, ifMatch);

        return yield* itemDetail(yield* getItem(id));
      }),
    ),
  ),
]);
