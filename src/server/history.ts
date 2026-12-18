import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { RunRegistry } from "../core/agentRun.ts";
import { Conflict } from "../core/errors.ts";
import { redo, restoreVersion, undo, updateDetails } from "../core/history.ts";
import type { Item } from "../core/items.ts";
import { Renders } from "../core/render.ts";
import { ItemPatch } from "../core/schema.ts";
import { itemDetail } from "./items.ts";
import { json, withId } from "./respond.ts";

const VersionBody = Schema.Struct({ versionId: Schema.NonEmptyString });

export const historyRoutes = HttpRouter.addAll(
  Effect.map(Renders, (renders) => {
    const travel = <E, R>(
      direction: "undo" | "redo" | "version",
      change: (id: string) => Effect.Effect<Item, E, R>,
    ) =>
      withId((id) =>
        Effect.gen(function* () {
          const runs = yield* RunRegistry;

          if (yield* runs.isRunning(id)) {
            return yield* new Conflict({
              message: "An agent is working on this item; wait for it or stop it first",
            });
          }

          const detail = yield* itemDetail(yield* change(id));
          const { entries, cursor, versions } = detail.history;
          const backward = direction === "undo";
          const entry = entries[backward ? cursor : cursor - 1];

          if (entry?.kind === "media") {
            const target = backward ? entry.from : entry.to;
            const revision = versions.find((v) => v.id === target)?.revision;

            if (revision !== undefined) yield* renders.prepare(id, revision);
          }

          return detail;
        }),
      );

    return [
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
      json("POST", "/api/item/history/undo", travel("undo", undo)),
      json("POST", "/api/item/history/redo", travel("redo", redo)),
      json(
        "POST",
        "/api/item/history/version",
        travel("version", (id) =>
          Effect.flatMap(HttpServerRequest.schemaBodyJson(VersionBody), (body) =>
            restoreVersion(id, body.versionId),
          ),
        ),
      ),
    ];
  }),
);
