import { expect } from "bun:test";

import { Effect, Schema } from "effect";

import { createItem, getItem } from "../src/core/items.ts";
import { testEffect } from "./effect.ts";
import { boardServer } from "./routeSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const idea = {
  title: "Wind",
  hook: "Loose hat",
  premise: "A race",
  why: "A visible goal",
  seconds: 9,
};

const outline = {
  title: "Wind",
  hook: "A flying hat",
  cast: "A runner",
  story: "It lands",
  look: "Wide",
  script: "Just in time",
};

const plan = {
  title: "Arrival",
  why: "Resolution",
  shots: [{ sketch: "", visual: "Hat lands", line: "Made it", purpose: "Close", seconds: 2 }],
};

it.live("a placeholder picks up the chosen story title, but a user's own title survives", () =>
  Effect.gen(function* () {
    const { sendJson } = yield* boardServer();
    const item = yield* createItem({ title: "Untitled" });

    const post = (creative: Schema.JsonObject, body: string) =>
      sendJson("POST", "/api/item/edit?id=" + item.id, { agent: "queue", body, creative });

    yield* post({ kind: "ideas", placeholder: "Untitled" }, "Find a subject");
    yield* post({ kind: "outline", options: [idea], conversation: true }, "Develop the first one");
    expect((yield* getItem(item.id)).doc.title).toBe("Untitled");
    yield* post({ kind: "board", outline }, "Create shots");
    expect((yield* getItem(item.id)).doc.title).toBe("Wind");
    yield* sendJson("PATCH", "/api/item?id=" + item.id, { title: "My movie" });
    yield* post({ kind: "produce", plan }, "Make it");
    expect((yield* getItem(item.id)).doc.title).toBe("My movie");
  }),
);
