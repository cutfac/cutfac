// @effect-diagnostics strictEffectProvide:off
import { expect } from "bun:test";

import { Effect, Layer, Option, Stream } from "effect";
import { FetchHttpClient } from "effect/http";

import { saveFilm } from "../src/core/compositionStore.ts";
import { Conflict, InvalidRequest, StaleRevision } from "../src/core/errors.ts";
import { acquireLock } from "../src/core/fileLock.ts";
import { ACTIVE_RUN_CONFLICT, updateDetails } from "../src/core/history.ts";
import { loadHistory } from "../src/core/historyStore.ts";
import { type IfMatch, NO_REVISION, ownerOf } from "../src/core/itemRevision.ts";
import { addFeedback, createItem, getItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { HistoryToolkit, historyHandlers } from "../src/mcp/history.ts";
import { McpRun } from "../src/mcp/runGuard.ts";
import { testEffect } from "./effect.ts";
import { ENDED, boardRun, changeFeedback, lockOf, smallFilm } from "./mcpGuardSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(
  Layer.mergeAll(tempWorkspace(), FetchHttpClient.layer, McpRun.layer(Option.none())),
);

const call = Effect.fnUntraced(function* (
  name: "undo_item" | "redo_item",
  params: { id: string; ifMatch?: IfMatch; entry?: string },
) {
  const handlers = yield* HistoryToolkit.pipe(Effect.provide(historyHandlers));
  const response = yield* handlers.handle(name, params).pipe(Effect.flatMap(Stream.runLast));

  return Option.getOrThrow(response).result;
});

const edited = Effect.gen(function* () {
  const { id } = yield* createItem({ title: "Original" });

  return yield* updateDetails(id, { title: "Edited" });
});

it.live("undo_item reports an empty stack and redo_item rejects an already applied edit", () =>
  Effect.gen(function* () {
    const { id } = yield* createItem({ title: "Original" });
    const undo = yield* Effect.flip(call("undo_item", { id }));
    expect(undo).toBeInstanceOf(InvalidRequest);
    expect(undo).toMatchObject({ message: "Nothing to undo" });
    yield* updateDetails(id, { title: "Edited" });
    const redo = yield* Effect.flip(call("redo_item", { id }));
    expect(redo).toBeInstanceOf(InvalidRequest);
    expect(redo).toMatchObject({ message: "Nothing to redo" });
  }),
);

it.live("undo_item and redo_item return the persisted cursor and revisions after each edit", () =>
  Effect.gen(function* () {
    const item = yield* edited;
    const { id } = item;
    const undone = yield* call("undo_item", { id });
    const original = yield* getItem(id);
    const history = yield* loadHistory(original);
    expect(original.doc.title).toBe("Original");
    expect(undone).toEqual({
      id,
      cursor: 0,
      entries: 1,
      canUndo: false,
      canRedo: true,
      revisions: { item: original.revision, history: history.revision, film: NO_REVISION },
    });

    const redone = yield* call("redo_item", {
      id,
      ifMatch: { owner: ownerOf(item), history: history.revision },
    });

    const restored = yield* getItem(id);
    expect(restored.doc.title).toBe("Edited");
    expect(redone).toEqual({
      id,
      cursor: 1,
      entries: 1,
      canUndo: true,
      canRedo: false,
      revisions: {
        item: restored.revision,
        history: (yield* loadHistory(restored)).revision,
        film: NO_REVISION,
      },
    });
  }),
);

it.live("undo_item leaves the edit intact on a stale history revision or entry", () =>
  Effect.gen(function* () {
    const item = yield* edited;
    const { id } = item;
    const history = yield* loadHistory(item);

    for (const params of [
      { id, ifMatch: { owner: ownerOf(item), history: NO_REVISION } },
      { id, entry: "another-entry" },
    ]) {
      const failure = yield* Effect.flip(call("undo_item", params));
      expect(failure).toBeInstanceOf(StaleRevision);
      expect(failure).toMatchObject({
        part: "history",
        current: history.revision,
      });
      expect((yield* getItem(id)).revision).toBe(item.revision);
      expect((yield* loadHistory(item)).revision).toBe(history.revision);
    }
  }),
);

for (const name of ["undo_item", "redo_item"] as const) {
  const ready = Effect.gen(function* () {
    const item = yield* edited;

    if (name === "redo_item") yield* call("undo_item", { id: item.id });

    return yield* getItem(item.id);
  });

  it.live(`${name} refuses a stale film even when the history revision matches`, () =>
    Effect.gen(function* () {
      const item = yield* ready;
      const current = yield* saveFilm(item, smallFilm("New ending"), undefined);
      const history = yield* loadHistory(item);
      const ifMatch = { owner: ownerOf(item), history: history.revision, film: NO_REVISION };
      const failure = yield* Effect.flip(call(name, { id: item.id, ifMatch }));

      expect(failure).toBeInstanceOf(StaleRevision);
      expect(failure).toMatchObject({ part: "film", current });
      expect((yield* getItem(item.id)).revision).toBe(item.revision);
      expect((yield* loadHistory(item)).revision).toBe(history.revision);
    }),
  );

  it.live(`${name} blocks a live caller on its own item`, () =>
    Effect.gen(function* () {
      const item = yield* ready;
      const { id } = item;
      const { feedback } = yield* addFeedback(id, { body: "Change the opening" });
      const token = { item: id, request: feedback.id, run: "active" };

      yield* changeFeedback(id, feedback.id, (entry) => ({ ...entry, run: boardRun(token.run) }));
      const history = yield* loadHistory(item);

      const failure = yield* call(name, { id }).pipe(
        Effect.provideService(McpRun, { token: Option.some(token) }),
        Effect.flip,
      );

      expect(failure).toBeInstanceOf(Conflict);
      expect(failure.message).toBe(ACTIVE_RUN_CONFLICT);
      expect((yield* getItem(id)).doc.title).toBe(item.doc.title);
      expect((yield* loadHistory(item)).revision).toBe(history.revision);
    }),
  );
}

it.live("redo_item refuses a live board run anywhere on the item", () =>
  Effect.gen(function* () {
    const { id } = yield* edited;
    yield* call("undo_item", { id });
    const { feedback } = yield* addFeedback(id, { body: "Change the opening" });
    yield* changeFeedback(id, feedback.id, (entry) => ({ ...entry, run: boardRun("active") }));
    const failure = yield* Effect.flip(call("redo_item", { id }));
    expect(failure).toBeInstanceOf(Conflict);
    expect(failure).toMatchObject({ message: ACTIVE_RUN_CONFLICT });
    expect((yield* getItem(id)).doc.title).toBe("Original");
  }),
);

it.live("undo_item rejects a run token stopped while acquiring the film lock", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const { id } = yield* edited;
    const { feedback } = yield* addFeedback(id, { body: "Change the opening" });
    const token = { item: id, request: feedback.id, run: "run-1" };

    const setRun = (status: "running" | "stopped") =>
      changeFeedback(id, feedback.id, (entry) => ({ ...entry, run: boardRun(token.run, status) }));

    yield* setRun("running");

    const failure = yield* call("undo_item", { id }).pipe(
      Effect.provideService(McpRun, { token: Option.some(token) }),
      Effect.provideService(Workspace, {
        ...ws,
        claimFolder: (rel) =>
          ws
            .claimFolder(rel)
            .pipe(
              Effect.tap((claimed) =>
                claimed && rel === lockOf(id)
                  ? setRun("stopped").pipe(Effect.provideService(Workspace, ws), Effect.orDie)
                  : Effect.void,
              ),
            ),
      }),
      Effect.flip,
    );

    expect(failure).toBeInstanceOf(Conflict);
    expect(failure).toMatchObject({ message: ENDED });
    expect((yield* getItem(id)).doc.title).toBe("Edited");
  }),
);

it.live("undo_item refuses to change details while another writer holds the film lock", () =>
  Effect.gen(function* () {
    const { id } = yield* edited;
    yield* acquireLock(lockOf(id));
    expect(yield* Effect.flip(call("undo_item", { id }))).toBeInstanceOf(Conflict);
    expect((yield* getItem(id)).doc.title).toBe("Edited");
  }),
);
