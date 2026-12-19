import { expect } from "bun:test";

import { Effect, Layer, Option, Schema } from "effect";

import { defineVideo } from "../src/core/composition.ts";
import { liveComposition, saveCommand, saveFilm } from "../src/core/compositionStore.ts";
import { requestEdit } from "../src/core/edits.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { mcpServer, upToDateAgents } from "./mcpClient.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("mcp save variant"), fakeAgents));

const Doc = Schema.Struct({ composition: Schema.Struct({ revision: Schema.String }) });

const Updated = Schema.Struct({ updated: Schema.Struct({ revision: Schema.String }) });

const Choice = Schema.Struct({
  variant: Schema.Struct({ id: Schema.String, revision: Schema.String }),
});

const film = defineVideo({
  version: 1,
  output: "Film.mp4",
  width: 160,
  height: 90,
  fps: { num: 30, den: 1 },
  scenes: [
    { id: "shot-0", frames: 30, background: "#111111", layers: [] },
    { id: "shot-1", frames: 30, background: "#222222", layers: [] },
  ],
});

const speed = { kind: "speed" as const, rate: 2, range: { from: 0, until: 30 } };

const NEXT_ACTION =
  "The video changed after your compose. Call compose with the item id, make this take again on the latest revision, then save it.";

const NEVER_COMPOSED = "Call compose with the item id first, make the take, then save it.";

it.live("save_variant without revision saves the revision its compose returned", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    yield* upToDateAgents;
    const server = yield* mcpServer(ws.root);
    const item = yield* createItem({ title: "Take" });
    const base = yield* server.call("compose", { id: item.id, film }, Doc);
    const { feedback } = yield* requestEdit(item.id, { body: "Two takes", variants: 2 });

    const saved = yield* server.call(
      "save_variant",
      { item: item.id, feedbackId: feedback.id, label: "first" },
      Choice,
    );

    expect(saved.variant.revision).toBe(base.composition.revision);

    const next = yield* server.call(
      "compose",
      { id: item.id, revision: base.composition.revision, command: speed },
      Updated,
    );

    const second = yield* server.call(
      "save_variant",
      { item: item.id, feedbackId: feedback.id, label: "second" },
      Choice,
    );

    expect(second.variant.revision).toBe(next.updated.revision);
    expect(second.variant.revision).not.toBe(saved.variant.revision);
  }),
);

it.live("save_variant without revision fails only when the film changed after compose", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    yield* upToDateAgents;
    const server = yield* mcpServer(ws.root);
    const item = yield* createItem({ title: "Board edit" });
    const base = yield* server.call("compose", { id: item.id, film }, Doc);
    const { feedback } = yield* requestEdit(item.id, { body: "Two takes", variants: 2 });

    const edited = yield* saveCommand(item.id, speed, base.composition.revision, "board");

    const error = yield* Effect.flip(
      server.call(
        "save_variant",
        { item: item.id, feedbackId: feedback.id, label: "stale" },
        Choice,
      ),
    );

    expect(error.message).toContain(NEXT_ACTION);

    const after = yield* getItem(item.id);

    expect(after.doc.feedback.find((f) => f.id === feedback.id)?.variants?.saved).toEqual([]);

    const saved = yield* server.call(
      "save_variant",
      {
        item: item.id,
        feedbackId: feedback.id,
        label: "explicit",
        revision: edited.revision,
      },
      Choice,
    );

    expect(saved.variant.revision).toBe(edited.revision);
  }),
);

it.live("save_variant without revision asks for compose when this server never composed", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    yield* upToDateAgents;
    const server = yield* mcpServer(ws.root);
    const item = yield* createItem({ title: "Never composed" });

    yield* saveFilm(item, film, undefined);
    const { feedback } = yield* requestEdit(item.id, { body: "Two takes", variants: 2 });

    const error = yield* Effect.flip(
      server.call(
        "save_variant",
        { item: item.id, feedbackId: feedback.id, label: "take" },
        Choice,
      ),
    );

    expect(error.message).toContain(NEVER_COMPOSED);

    const after = yield* getItem(item.id);

    expect(after.doc.feedback.find((f) => f.id === feedback.id)?.variants?.saved).toEqual([]);
    expect(Option.getOrThrow(yield* liveComposition(after)).film.output).toBe("Film.mp4");
  }),
);
