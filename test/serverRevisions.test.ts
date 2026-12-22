import { expect } from "bun:test";
import { createHash } from "node:crypto";

import { Effect, Layer, Schema } from "effect";

import { updateDetails } from "../src/core/history.ts";
import { createItem } from "../src/core/items.ts";
import { changeKept } from "../src/core/keptStore.ts";
import { changePlanning } from "../src/core/planningStore.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { boardServer, decodedOf } from "./routeSupport.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Revisions"), fakeAgents));

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const Revisions = Schema.Struct({
  item: Schema.String,
  planning: Schema.String,
  history: Schema.String,
  kept: Schema.String,
});

const Stale = Schema.Struct({
  error: Schema.String,
  stale: Schema.Struct({ part: Schema.String, current: Schema.String }),
});

it.live("a stale details change answers 409 with the part that changed and its revision", () =>
  Effect.gen(function* () {
    const server = yield* boardServer();
    const item = yield* createItem({ title: "Harbor" });
    const changed = yield* updateDetails(item.id, { title: "Harbor at dawn" });

    const response = yield* server.sendJson("PATCH", `/api/item?id=${item.id}`, {
      title: "Mine",
      ifMatch: { owner: item.doc.created ?? "", item: item.revision },
    });

    expect(response.status).toBe(409);
    expect(yield* decodedOf(Stale, response)).toEqual({
      error: "This video's details changed since they were read. Read them again and retry.",
      stale: { part: "item", current: changed.revision },
    });
  }),
);

it.live("a stale kept change returns 409 and can be retried with the current revision", () =>
  Effect.gen(function* () {
    const server = yield* boardServer();
    const item = yield* createItem({ title: "Harbor" });
    const source = yield* createItem({ title: "Source" });

    const add = (kept: string) =>
      server.sendJson("POST", `/api/item/kept?id=${item.id}`, {
        add: { kind: "item", item: { id: source.id } },
        ifMatch: { owner: item.doc.created ?? "", kept },
      });

    const response = yield* add("outdated");
    expect(response.status).toBe(409);
    const { stale } = yield* decodedOf(Stale, response);
    expect(stale).toEqual({ part: "kept", current: "none" });
    const saved = yield* add(stale.current);
    expect(saved.status).toBe(200);
    expect(
      (yield* decodedOf(Schema.Struct({ revisions: Revisions }), saved)).revisions.kept,
    ).not.toBe(stale.current);
  }),
);

it.live("an item's revisions are the tokens of the files it was read from", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const server = yield* boardServer();
    const item = yield* createItem({ title: "Harbor" });
    const source = yield* createItem({ title: "Source" });
    const note = { id: "n1", kind: "note" as const, x: 0, y: 0, text: "Keep" };
    yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "add", item: note }] });
    yield* updateDetails(item.id, { hook: "Wait for it" });
    yield* changeKept(item.id, { add: { kind: "item", item: { id: source.id } } });

    const detail = yield* server.send(`/api/item?id=${item.id}`);
    const { revisions } = yield* decodedOf(Schema.Struct({ revisions: Revisions }), detail);
    const summaries = yield* server.send("/api/items");

    const listed = yield* decodedOf(
      Schema.Array(Schema.Struct({ id: Schema.String, revision: Schema.String })),
      summaries,
    );

    const files = ["item.yaml", "planning.json", "history/history.yaml", "pointers.json"];

    const [itemText, planning, history, kept] = yield* Effect.forEach(files, (name) =>
      ws.readText(`${item.dir}/${name}`),
    );

    expect(revisions).toEqual({
      item: sha256(itemText!),
      planning: sha256(planning!),
      history: sha256(history!),
      kept: sha256(kept!),
    });
    expect(listed.find((summary) => summary.id === item.id)?.revision).toBe(sha256(itemText!));
  }),
);
