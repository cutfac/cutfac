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

const decodeChange = Schema.decodeUnknownEffect(KeptChange);

const decodeGuard = Schema.decodeUnknownEffect(Guard);

export const keptRoutes = HttpRouter.addAll([
  json(
    "POST",
    "/api/item/kept",
    withId((id) =>
      Effect.gen(function* () {
        const body = yield* (yield* HttpServerRequest.HttpServerRequest).json;
        const change = yield* decodeChange(body);
        const { ifMatch } = yield* decodeGuard(body);
        yield* changeKept(id, change, ifMatch);

        return yield* itemDetail(yield* getItem(id));
      }),
    ),
  ),
]);
