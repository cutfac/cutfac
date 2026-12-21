import { Effect } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { getItem } from "../core/items.ts";
import { KeptChange } from "../core/keptPointers.ts";
import { changeKept } from "../core/keptStore.ts";
import { itemDetail } from "./items.ts";
import { json, withId } from "./respond.ts";

export const keptRoutes = HttpRouter.addAll([
  json(
    "POST",
    "/api/item/kept",
    withId((id) =>
      Effect.gen(function* () {
        const change = yield* HttpServerRequest.schemaBodyJson(KeptChange);
        yield* changeKept(id, change);

        return yield* itemDetail(yield* getItem(id));
      }),
    ),
  ),
]);
