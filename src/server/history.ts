import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { RunRegistry } from "../core/agentRun.ts";
import { Conflict } from "../core/errors.ts";
import { redo, restoreVersion, undo, updateDetails } from "../core/history.ts";
import type { Item } from "../core/items.ts";
import { ItemPatch } from "../core/schema.ts";
import { itemDetail } from "./items.ts";
import { json, withId } from "./respond.ts";

const VersionBody = Schema.Struct({ versionId: Schema.NonEmptyString });

const travel = <E, R>(change: (id: string) => Effect.Effect<Item, E, R>) =>
  withId((id) =>
    Effect.gen(function* () {
      const runs = yield* RunRegistry;

      if (yield* runs.isRunning(id)) {
        return yield* new Conflict({
          message: "An agent is working on this item; wait for it or stop it first",
        });
      }

      return yield* itemDetail(yield* change(id));
    }),
  );

export const historyRoutes = HttpRouter.addAll([
  json(
    "PATCH",
    "/api/item",
    withId((id) =>
      HttpServerRequest.schemaBodyJson(ItemPatch).pipe(
        Effect.flatMap((patch) => updateDetails(id, patch)),
        Effect.flatMap(itemDetail),
      ),
    ),
  ),
  json("POST", "/api/item/history/undo", travel(undo)),
  json("POST", "/api/item/history/redo", travel(redo)),
  json(
    "POST",
    "/api/item/history/version",
    travel((id) =>
      Effect.flatMap(HttpServerRequest.schemaBodyJson(VersionBody), (body) =>
        restoreVersion(id, body.versionId),
      ),
    ),
  ),
]);
