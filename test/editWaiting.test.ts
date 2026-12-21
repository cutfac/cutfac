import { describe, expect } from "bun:test";

import { Crypto, Effect, Fiber, Ref } from "effect";

import { cancelWaiting } from "../src/core/editWaiting.ts";
import { WorkspaceError } from "../src/core/errors.ts";
import { type Item, addFeedback, createItem, getItem, mutateItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import {
  editable,
  evidenceOf,
  gate,
  idsFrom,
  interruptedAt,
  partOf,
  requestFolders,
} from "./pointerPartSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("Waiting requests"));

/** An owner with a request waiting for the board's agent that keeps a part's files. */
const lineUp = Effect.fnUntraced(function* (owner: Item, key: string) {
  const { item: b, revision } = yield* editable(`Source ${key}`);
  const input = { body: "Later", pointers: [partOf(b, { key, revision, timecode: 0 })] };
  const { feedback } = yield* addFeedback(owner.id, input, { agent: "claude" });

  return feedback.id;
});

describe("cancelling waiting requests", () => {
  it.live("a request cancelled as the cancel is saved loses its files", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const waiting = yield* lineUp(owner, "k");
      const file = `${owner.dir}/item.yaml`;

      yield* interruptedAt((hold) =>
        cancelWaiting(owner.id, waiting).pipe(
          Effect.provideService(Workspace, {
            ...ws,
            writeYaml: (path, schema, value) =>
              path === file
                ? Effect.andThen(ws.writeYaml(path, schema, value), hold)
                : ws.writeYaml(path, schema, value),
          }),
        ),
      );

      expect((yield* getItem(owner.id)).doc.feedback).toStrictEqual([]);
      expect(yield* requestFolders(ws, owner)).toStrictEqual([]);
    }),
  );

  it.live("a cancel saved before its reread fails still takes the request's files", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const waiting = yield* lineUp(owner, "k");
      const file = `${owner.dir}/item.yaml`;
      const saved = yield* Ref.make(false);

      const error = yield* Effect.flip(
        cancelWaiting(owner.id, waiting).pipe(
          Effect.provideService(Workspace, {
            ...ws,
            writeYaml: (path, schema, value) =>
              ws
                .writeYaml(path, schema, value)
                .pipe(Effect.tap(() => (path === file ? Ref.set(saved, true) : Effect.void))),
            readText: (path) =>
              Effect.flatMap(Ref.get(saved), (after) =>
                after && path === file
                  ? Effect.fail(new WorkspaceError({ message: "Read failed" }))
                  : ws.readText(path),
              ),
          }),
        ),
      );

      expect(error.message).toBe("Read failed");
      expect((yield* getItem(owner.id)).doc.feedback).toStrictEqual([]);
      expect(yield* requestFolders(ws, owner)).toStrictEqual([]);
    }),
  );

  // Regression: Cancel all on a board that read the line took a request that joined after the read.
  it.live(
    "cancelling the listed requests keeps one that joined after the board read the line",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const owner = yield* createItem({ title: "Owner" });
        const one = yield* lineUp(owner, "one");
        const seen = (yield* getItem(owner.id)).doc.feedback.map((f) => f.id);
        const two = yield* lineUp(owner, "two");

        yield* cancelWaiting(owner.id, undefined, seen);

        expect(seen).toStrictEqual([one]);
        expect((yield* getItem(owner.id)).doc.feedback.map((f) => f.id)).toStrictEqual([two]);
        expect(yield* requestFolders(ws, owner)).toStrictEqual([two]);
      }),
  );

  it.live("cancelling the line without a list takes every waiting request and its files", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });

      yield* lineUp(owner, "one");
      yield* lineUp(owner, "two");
      yield* cancelWaiting(owner.id);

      expect((yield* getItem(owner.id)).doc.feedback).toStrictEqual([]);
      expect(yield* requestFolders(ws, owner)).toStrictEqual([]);
    }),
  );

  it.live("a cancel leaves alone a newer request that took the cancelled one's id", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("Source");
      const { feedback } = yield* addFeedback(owner.id, { body: "Later" }, { agent: "claude" });
      const cleanup = yield* gate();

      const cancel = yield* Effect.forkChild(
        cancelWaiting(owner.id, feedback.id).pipe(
          Effect.provideService(Workspace, {
            ...ws,
            remove: (path) =>
              path.endsWith(`/edits/${feedback.id}`)
                ? Effect.andThen(cleanup.hold, ws.remove(path))
                : ws.remove(path),
          }),
        ),
      );

      yield* Effect.raceFirst(Effect.asVoid(Fiber.await(cancel)), cleanup.reached);
      const ids = yield* idsFrom(feedback.id);
      const pointers = [partOf(b, { key: "k", revision, timecode: 0 })];

      const newer = yield* addFeedback(owner.id, { body: "Now", pointers }).pipe(
        Effect.provideService(Crypto.Crypto, ids.crypto),
      );

      yield* cleanup.release;
      yield* Fiber.join(cancel);

      expect(newer.feedback.id).toBe(feedback.id);
      expect(yield* ws.exists(`${owner.dir}/${evidenceOf(feedback.id, "k")}/excerpt.json`)).toBe(
        true,
      );
    }),
  );

  it.live("a cancel keeps the files of a request that shares the cancelled one's id", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { feedback } = yield* addFeedback(owner.id, { body: "Done" });
      const after = `${owner.dir}/edits/${feedback.id}/after.mp4`;

      yield* ws.writeText(after, "after");

      yield* mutateItem(owner.id, (doc) =>
        Effect.succeed({
          ...doc,
          feedback: [
            { ...feedback, status: "resolved" as const },
            { ...feedback, waiting: "claude" as const },
          ],
        }),
      );

      yield* cancelWaiting(owner.id);

      expect((yield* getItem(owner.id)).doc.feedback.map(({ status }) => status)).toStrictEqual([
        "resolved",
      ]);
      expect(yield* ws.exists(after)).toBe(true);
    }),
  );
});
