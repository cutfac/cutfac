import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { RunRegistry } from "../core/agentRun.ts";
import { Conflict } from "../core/errors.ts";
import { redo, restoreVersion, undo, updateDetails } from "../core/history.ts";
import { IfMatch } from "../core/itemRevision.ts";
import type { Item } from "../core/items.ts";
import { ItemPatch } from "../core/schema.ts";
import { itemDetail } from "./items.ts";
import { json, withId } from "./respond.ts";

const DetailsBody = Schema.Struct({ ...ItemPatch.fields, ifMatch: Schema.optional(IfMatch) });

/** `entry` is the id of the history entry the user expects Undo or Redo to take back or redo. */
const TravelBody = Schema.Struct({
  ifMatch: Schema.optional(IfMatch),
  entry: Schema.optional(Schema.NonEmptyString),
});

const VersionBody = Schema.Struct({
  versionId: Schema.NonEmptyString,
  ifMatch: Schema.optional(IfMatch),
});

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

const step = (direction: typeof undo) =>
  travel((id) =>
    Effect.flatMap(HttpServerRequest.schemaBodyJson(TravelBody), (body) =>
      direction(id, body.ifMatch, body.entry),
    ),
  );

export const historyRoutes = HttpRouter.addAll([
  json(
    "PATCH",
    "/api/item",
    withId((id) =>
      HttpServerRequest.schemaBodyJson(DetailsBody).pipe(
        Effect.flatMap(({ ifMatch, ...patch }) => updateDetails(id, patch, ifMatch)),
        Effect.flatMap(itemDetail),
      ),
    ),
  ),
  json("POST", "/api/item/history/undo", step(undo)),
  json("POST", "/api/item/history/redo", step(redo)),
  json(
    "POST",
    "/api/item/history/version",
    travel((id) =>
      Effect.flatMap(HttpServerRequest.schemaBodyJson(VersionBody), (body) =>
        restoreVersion(id, body.versionId, body.ifMatch),
      ),
    ),
  ),
]);
