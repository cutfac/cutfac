import { describe, expect } from "bun:test";

import { Effect, Layer, Option, Ref, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";

import { addFeedback, createItem, updateItem } from "../src/core/items.ts";
import { KeptEntryView } from "../src/core/keptPointers.ts";
import { changeKept } from "../src/core/keptStore.ts";
import { Workspace, type WorkspaceService } from "../src/core/workspace.ts";
import { ItemsToolkit, itemsHandlers } from "../src/mcp/items.ts";
import { McpRun } from "../src/mcp/runGuard.ts";
import { scene, video } from "./cutFixtures.ts";
import { testEffect } from "./effect.ts";
import { mcpServer } from "./mcpClient.ts";
import { boardServer, decodedOf, jsonOf } from "./routeSupport.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Kept"), fakeAgents));

const to = (id: string, created?: string) => ({
  kind: "item" as const,
  item: created === undefined ? { id } : { id, created },
});

const Detail = Schema.Struct({
  kept: Schema.optionalKey(Schema.Array(KeptEntryView)),
  keptError: Schema.optionalKey(Schema.String),
});

const states = (detail: typeof Detail.Type) =>
  detail.kept?.map(({ pointer, title, state }) => ({ id: pointer.item.id, title, state }));

describe("videos kept on a video over HTTP", () => {
  it.live("are changed with POST /api/item/kept, which answers with the item", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const server = yield* boardServer();
      const owner = yield* createItem({ title: "Owner" });
      const source = yield* createItem({ title: "Source" });
      const sceneId = `${owner.id}/edits/scenes/abcdef12/1`;

      const others = yield* Effect.forEach(["B", "C", "D", "E", "F"], (title) =>
        createItem({ title }),
      );

      yield* ws.writeText(`items/${sceneId}/item.yaml`, "title: Scene 1\n");

      const post = (id: string, change: Schema.JsonObject) =>
        server.sendJson("POST", `/api/item/kept?id=${encodeURIComponent(id)}`, change);

      const added = yield* post(owner.id, { add: to(source.id) });

      expect(added.status).toBe(200);
      expect(states(yield* decodedOf(Detail, added))).toStrictEqual([
        { id: source.id, title: "Source", state: "available" },
      ]);

      const refused = yield* Effect.forEach(
        [
          [owner.id, { add: to("nowhere") }],
          [owner.id, { add: to(others[0]?.id ?? "", "2000-01-01T00:00:00.000Z") }],
          [owner.id, { add: to(owner.id) }],
          [owner.id, { add: { ...to(source.id), part: { key: "whole", revision: "r1" } } }],
          [sceneId, { add: to(source.id) }],
          [owner.id, { keep: source.id }],
        ] as const,
        ([id, change]) => Effect.map(post(id, change), (response) => response.status),
      );

      expect(refused).toStrictEqual([404, 409, 400, 400, 400, 400]);

      for (const other of others.slice(0, 4)) yield* post(owner.id, { add: to(other.id) });
      const sixth = yield* post(owner.id, { add: to(others[4]?.id ?? "") });

      expect([sixth.status, yield* jsonOf(sixth)]).toStrictEqual([
        400,
        { error: "A video can keep up to 5 videos" },
      ]);

      const removed = yield* post(owner.id, { remove: source.id });
      const kept = (yield* decodedOf(Detail, removed)).kept ?? [];

      expect([removed.status, kept.length]).toStrictEqual([200, 4]);
    }),
  );

  it.live("show each kept video as it is now, and a list that can't be read", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { send, sendJson } = yield* boardServer();
      const owner = yield* createItem({ title: "Owner" });
      const live = yield* createItem({ title: "Live" });
      const gone = yield* createItem({ title: "Gone" });
      const swapped = yield* createItem({ title: "Swapped" });
      const sceneId = `${owner.id}/edits/scenes/abcdef12/1`;

      yield* ws.writeText(`items/${sceneId}/item.yaml`, "title: Scene 1\n");
      yield* Effect.forEach([live, gone, swapped], (source) =>
        changeKept(owner.id, { add: to(source.id) }),
      );
      yield* updateItem(live.id, { title: "Live now" });
      yield* ws.remove(gone.dir);
      yield* ws.writeText(
        `${swapped.dir}/item.yaml`,
        JSON.stringify({ title: "Other", created: "2027-01-01T00:00:00.000Z" }),
      );

      const detail = (id: string) =>
        Effect.flatMap(send(`/api/item?id=${encodeURIComponent(id)}`), (response) =>
          decodedOf(Detail, response),
        );

      expect(states(yield* detail(owner.id))).toStrictEqual([
        { id: live.id, title: "Live now", state: "available" },
        { id: gone.id, title: "Gone", state: "missing" },
        { id: swapped.id, title: "Swapped", state: "replaced" },
      ]);
      expect(yield* detail(sceneId)).toStrictEqual({});

      yield* ws.writeText(`${owner.dir}/pointers.json`, "{ not json");
      expect(yield* detail(owner.id)).toMatchObject({ kept: [], keptError: expect.any(String) });

      const reset = yield* sendJson("POST", `/api/item/kept?id=${owner.id}`, { reset: true });

      expect([reset.status, yield* decodedOf(Detail, reset)]).toStrictEqual([200, { kept: [] }]);
    }),
  );
});

it.live("get_item gives the kept videos as live evidence, and nothing when none are kept", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const owner = yield* createItem({ title: "Owner" });
    const plain = yield* createItem({ title: "Plain" });
    const source = yield* createItem({ title: "Source" });

    yield* changeKept(owner.id, { add: to(source.id) });
    yield* updateItem(source.id, { title: "Source now" });

    const server = yield* mcpServer(ws.root);

    const get = (id: string) =>
      server.call(
        "get_item",
        { id },
        Schema.Struct({ kept: Schema.optionalKey(Schema.Array(Schema.Unknown)) }),
      );

    expect((yield* get(owner.id)).kept).toStrictEqual([
      {
        state: "available",
        id: source.id,
        title: "Source now",
        status: "drafting",
        absDir: yield* ws.abs(source.dir),
        read: [`get_item({id:${JSON.stringify(source.id)}})`],
      },
    ]);
    expect(yield* get(plain.id)).not.toHaveProperty("kept");
  }),
);

const Evidence = Schema.Struct({
  composition: Schema.optionalKey(Schema.Struct({ scenes: Schema.Finite })),
});

const Seen = Schema.Struct({
  kept: Schema.Array(Evidence),
  pointerDetails: Schema.Array(Schema.Struct({ pointers: Schema.Array(Evidence) })),
});

const filmOf = (count: number) =>
  JSON.stringify(video(Array.from({ length: count }, (_, index) => scene(`s${index}`))));

/** get_item as the MCP server answers it, on `ws`. */
const getItemOn = (ws: WorkspaceService, id: string) =>
  Effect.gen(function* () {
    const toolkit = yield* ItemsToolkit;
    const results = yield* Stream.runCollect(yield* toolkit.handle("get_item", { id }));

    return yield* Schema.decodeUnknownEffect(Seen)(results.at(-1)?.encodedResult);
  }).pipe(
    // The test is the entry point that gives the MCP handlers their services.
    // @effect-diagnostics-next-line strictEffectProvide:off
    Effect.provide(
      itemsHandlers.pipe(
        Layer.provide([
          Layer.succeed(Workspace, ws),
          McpRun.layer(Option.none()),
          FetchHttpClient.layer,
        ]),
      ),
    ),
  );

it.live("get_item reads a video both attached and kept once, so both say the same", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const owner = yield* createItem({ title: "Owner" });
    const source = yield* createItem({ title: "Source" });
    const film = `${source.dir}/composition.json`;

    yield* ws.writeText(film, filmOf(1));
    yield* addFeedback(owner.id, { body: "Like this", pointers: [to(source.id)] });
    yield* changeKept(owner.id, { add: to(source.id) });

    const reads = yield* Ref.make(1);

    const growing: WorkspaceService = {
      ...ws,
      peekText: (full, maxBytes) =>
        full.endsWith(`/${film}`)
          ? Effect.tap(ws.peekText(full, maxBytes), () =>
              Effect.flatMap(
                Ref.updateAndGet(reads, (count) => count + 1),
                (count) => ws.writeText(film, filmOf(count)),
              ),
            )
          : ws.peekText(full, maxBytes),
    };

    const seen = yield* getItemOn(growing, owner.id);
    const attached = seen.pointerDetails.flatMap(({ pointers }) => pointers);

    expect([...seen.kept, ...attached].map(({ composition }) => composition?.scenes)).toStrictEqual(
      [1, 1],
    );
  }),
);
