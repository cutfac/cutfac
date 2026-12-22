import { expect } from "bun:test";

import { Effect, Fiber, Result } from "effect";

import { defineVideo } from "../src/core/composition.ts";
import { describeFilm, saveFilm, sourceFile } from "../src/core/compositionStore.ts";
import { acceptEdit } from "../src/core/editAccept.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { rewordWaiting } from "../src/core/editWaiting.ts";
import { StaleRevision } from "../src/core/errors.ts";
import { ownerOf, staleRevision } from "../src/core/itemRevision.ts";
import { type Item, addFeedback, createItem, getItem } from "../src/core/items.ts";
import { loadPlanning } from "../src/core/planningFile.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import { type FeedbackInput, ItemDoc } from "../src/core/schema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { itemFiles } from "./itemFiles.ts";
import { gate } from "./pointerPartSupport.ts";
import { boardServer, jsonOf } from "./routeSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("requests"));

const frame = { sketch: "", visual: "Platform", purpose: "Opening", seconds: 2, line: "Go" };

const concept = {
  title: "Return",
  why: "Waiting",
  shots: [frame, { ...frame, visual: "Steps", line: "Stay" }],
};

const entryOf = (item: Item, feedbackId: string) =>
  item.doc.feedback.find((f) => f.id === feedbackId);

const film = defineVideo({
  version: 1,
  output: "Return.mp4",
  width: 320,
  height: 180,
  fps: { num: 30, den: 1 },
  scenes: [{ id: "station", frames: 30, background: "#223344", layers: [] }],
});

/** A storyboard the user is editing: a draft on its first version, and the plan's revision. */
const drafting = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "Return" });
  const { feedback } = yield* requestEdit(item.id, { body: "Plan", creative: { kind: "board" } });

  const resolved = yield* resolveEdit(item.id, feedback.id, "Ready", undefined, {
    concepts: [concept],
  });

  const version = (yield* readPlanning(resolved)).versions[0]!;

  if (version.value.kind !== "board") return yield* Effect.die("Missing storyboard");
  const plan = { ...version.value.plan, title: "Coming back" };

  yield* changePlanning(item.id, {
    kind: "draft",
    base: version.id,
    expected: null,
    value: { kind: "board", plan },
  });

  const current = yield* getItem(item.id);
  const { revision } = yield* loadPlanning(current);

  const input: FeedbackInput = {
    body: "Make the opening slower",
    requestKey: "send-1",
    storyboard: { parent: feedback.id, base: version.id, plan, selected: [1] },
  };

  return { id: item.id, input, ifMatch: { owner: ownerOf(current), planning: revision } };
});

// Regression: a request sent from a plan another window changed saved the user's draft as a
// version first and only then failed.
it.live("a storyboard request on a plan changed since it was read saves nothing", () =>
  Effect.gen(function* () {
    const { id, input, ifMatch } = yield* drafting();

    yield* changePlanning(id, {
      kind: "canvas",
      ops: [{ op: "add", item: { id: "n1", kind: "note", x: 0, y: 900, text: "Later" } }],
    });

    const before = yield* itemFiles(id);
    const error = yield* Effect.flip(acceptEdit(id, input, undefined, Effect.void, ifMatch));

    expect(error).toBeInstanceOf(StaleRevision);
    expect(error).toMatchObject({ part: "planning" });
    expect(yield* itemFiles(id)).toEqual(before);
  }),
);

// Regression: a send retried after its first attempt landed was refused as stale, because that
// attempt's own checkpoint changed the plan the retry names.
it.live("a send retried with its request key is answered as the first send was", () =>
  Effect.gen(function* () {
    const { id, input, ifMatch } = yield* drafting();
    const first = yield* acceptEdit(id, input, undefined, Effect.void, ifMatch);
    const again = yield* acceptEdit(id, input, undefined, Effect.void, ifMatch);

    expect(again.duplicate).toBe(true);
    expect(again.feedback.id).toBe(first.feedback.id);
  }),
);

it.live("a chat selection made on an older film returns the current film token", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Return" });
    const revision = yield* saveFilm(item, film, undefined);
    const error = yield* Effect.flip(acceptEdit(item.id, { body: "Fix it", revision: "old" }));
    expect(error).toStrictEqual(staleRevision("film", revision));
  }),
);

for (const publication of ["checkpoint", "remembered film"] as const) {
  it.live(`a replaced owner after a chat ${publication} is not a retryable stale send`, () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { id, input, ifMatch } = yield* drafting();
      const item = yield* getItem(id);
      const checkpoint = publication === "checkpoint";

      if (!checkpoint) yield* ws.writeText(sourceFile(item), JSON.stringify(film));
      const media = { body: "Edit this", revision: (yield* describeFilm(item, film)).revision };
      const replaced = "2030-01-01T00:00:00.000Z";

      const result = yield* acceptEdit(
        id,
        checkpoint ? input : media,
        undefined,
        Effect.void,
        ifMatch,
      ).pipe(
        Effect.provideService(Workspace, {
          ...ws,
          writeText: (file, text) =>
            Effect.gen(function* () {
              yield* ws.writeText(file, text);

              if (
                checkpoint
                  ? file === `${item.dir}/planning.json`
                  : file.includes("/compositions/revisions/")
              )
                yield* ws.writeYaml(`${item.dir}/item.yaml`, ItemDoc, {
                  ...item.doc,
                  created: replaced,
                });
            }),
        }),
        Effect.result,
      );

      const stored = yield* getItem(id);
      expect(ownerOf(stored)).toBe(replaced);
      expect(stored.doc.feedback).toEqual(item.doc.feedback);
      expect(Result.isFailure(result) && result.failure._tag).toBe("Conflict");
    }),
  );
}

// Regression: a comment added from a board that read the item before another change was saved
// as if the board had seen that change.
it.live("a comment added from a stale read is refused", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Clip" });
    const ifMatch = { owner: ownerOf(item), item: item.revision };
    yield* addFeedback(item.id, { body: "From another window" });
    const before = yield* itemFiles(item.id);

    const error = yield* Effect.flip(
      addFeedback(
        item.id,
        { body: "Late" },
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        false,
        ifMatch,
      ),
    );

    expect(error).toBeInstanceOf(StaleRevision);
    expect(error).toMatchObject({ part: "item" });
    expect(yield* itemFiles(item.id)).toEqual(before);
  }),
);

// Regression: rewording a waiting request replaced the text another window had just given it.
it.live("rewording a request whose text changed since it was read keeps the newer text", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Clip" });
    const asked = "Make it short";
    const { feedback } = yield* addFeedback(item.id, { body: asked }, { agent: "claude" });

    yield* rewordWaiting(item.id, feedback.id, "Make it shorter", asked);
    const error = yield* Effect.flip(rewordWaiting(item.id, feedback.id, "Make it red", asked));

    expect(error).toBeInstanceOf(StaleRevision);
    expect(error).toMatchObject({ part: "item" });
    expect(entryOf(yield* getItem(item.id), feedback.id)?.body).toBe("Make it shorter");
  }),
);

it.live("Done as is refuses a waiting request reworded before its item lease", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const { id } = yield* createItem({ title: "Clip" });
    const { item, feedback } = yield* addFeedback(id, { body: "before" }, { agent: "claude" });
    const resolving = yield* gate();

    const server = yield* boardServer().pipe(
      Effect.provideService(Workspace, {
        ...ws,
        exclusive: (key, effect) =>
          Effect.andThen(
            key.startsWith("item:") ? resolving.hold : Effect.void,
            ws.exclusive(key, effect),
          ),
      }),
    );

    const response = yield* Effect.forkChild(
      server.sendJson("POST", `/api/item/feedback/resolve?id=${id}`, {
        feedbackId: feedback.id,
        resolution: "Keep before",
        ifMatch: { owner: ownerOf(item), item: item.revision },
      }),
    );

    yield* resolving.reached;
    const reworded = yield* rewordWaiting(id, feedback.id, "later", "before");
    const before = yield* itemFiles(id);
    yield* resolving.release;
    const result = yield* Fiber.join(response);

    expect(result.status).toBe(409);
    expect(yield* jsonOf(result)).toMatchObject({
      stale: { part: "item", current: reworded.revision },
    });
    expect(yield* itemFiles(id)).toEqual(before);
    expect(entryOf(yield* getItem(id), feedback.id)).toMatchObject({
      body: "later",
      status: "open",
      waiting: "claude",
    });
  }),
);

// Regression: an agent resolving a request after the user closed it replaced the user's
// resolution with the agent's.
it.live("an agent resolving a request the user already closed keeps the user's resolution", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Clip" });
    const { feedback } = yield* addFeedback(item.id, { body: "Tighten the cut" });

    yield* resolveEdit(item.id, feedback.id, "Fine as it is");
    const after = yield* resolveEdit(item.id, feedback.id, "Tightened the second scene");

    expect(entryOf(after, feedback.id)).toMatchObject({
      status: "resolved",
      resolution: "Fine as it is",
    });
  }),
);
