import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem } from "effect";

import { sha256 } from "../src/core/crypto.ts";
// @effect-diagnostics strictEffectProvide:off
import { Conflict, NotFound } from "../src/core/errors.ts";
import { fileKey } from "../src/core/fileName.ts";
import { deliveredFile, orderStatus, requestChanges, submitOrder } from "../src/core/trial.ts";
import { Workspace } from "../src/core/workspace.ts";
import { initWorkspace } from "../src/core/workspaceRoot.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(BunServices.layer);

it.live(
  "only reviewed files reach their customer and a stale revision cannot replace the next round",
  () =>
    Effect.gen(function* () {
      const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      yield* initWorkspace(root, { name: "Orders" });
      yield* Effect.gen(function* () {
        const ws = yield* Workspace;
        const key = "a".repeat(48);
        const other = "b".repeat(48);

        const order = {
          product: "https://example.org",
          channel: "Instagram",
          style: "전후 비교",
          audience: "",
          notes: "",
        } as const;

        yield* submitOrder(key, order);
        yield* submitOrder(other, order);
        const dir = "orders/" + fileKey(yield* sha256(key)) + "/v1/";
        yield* ws.writeText(dir + "draft.jpg", "draft");
        yield* ws.writeText(dir + "ready.yaml", "files: [final.jpg]\ncaption: Finished");
        expect((yield* orderStatus(key)).deliveries).toHaveLength(0);
        yield* ws.writeText(dir + "final.jpg", "approved");
        expect(yield* Effect.flip(deliveredFile(other, 1, "final.jpg"))).toBeInstanceOf(NotFound);
        expect(yield* Effect.flip(deliveredFile(key, 1, "draft.jpg"))).toBeInstanceOf(NotFound);
        const revision = { message: "Change the ending", round: 1 };
        yield* requestChanges(key, revision);
        yield* submitOrder(key, order);
        expect(yield* Effect.flip(requestChanges(key, revision))).toBeInstanceOf(Conflict);
        expect((yield* orderStatus(key)).changes.map((c) => c.message)).toEqual([revision.message]);
        expect(yield* deliveredFile(key, 1, "final.jpg")).toBe(yield* ws.abs(dir + "final.jpg"));
      }).pipe(Effect.provide(Workspace.layer(root)));
    }),
);
