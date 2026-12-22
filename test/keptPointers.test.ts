import { describe, expect } from "bun:test";

import { Deferred, Effect, Fiber, FileSystem, Result } from "effect";
import { TestClock } from "effect/testing";

import { acceptEdit } from "../src/core/editAccept.ts";
import { restoreCodeFrom, saveCodeTo } from "../src/core/editCode.ts";
import { Conflict, InvalidRequest, type WorkspaceError } from "../src/core/errors.ts";
import { withItemLease } from "../src/core/itemLock.ts";
import { NO_REVISION, ownerOf } from "../src/core/itemRevision.ts";
import { type Item, addFeedback, createItem, getItem } from "../src/core/items.ts";
import type { KeptChange } from "../src/core/keptPointers.ts";
import { changeKept, keptDetail, keptOrEmpty, readKept } from "../src/core/keptStore.ts";
import type { ItemPointer } from "../src/core/schema.ts";
import { Workspace, type WorkspaceService } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("Kept"));

const to = (id: string, created?: string): ItemPointer => ({
  kind: "item",
  item: created === undefined ? { id } : { id, created },
});

const ids = (id: string) =>
  Effect.map(readKept(id), ({ kept }) => kept.map((entry) => entry.pointer.item.id));

const refusal = (id: string, change: KeptChange) => Effect.flip(changeKept(id, change));

const videos = (...titles: ReadonlyArray<string>) =>
  Effect.forEach(titles, (title) => createItem({ title }));

const entryFor = (id: string, created: string | undefined, title: string) => ({
  pointer: to(id, created),
  title,
  added: "2026-01-01T00:00:00.000Z",
});

const listOf = (...kept: ReadonlyArray<Item>) =>
  JSON.stringify({
    version: 1,
    kept: kept.map((video) => entryFor(video.id, video.doc.created, video.doc.title)),
  });

/** Starts `blocked` while the owner's lease is held, runs `meanwhile` once it waits, and lets it go. */
const whileLeased = <A, E, R>(
  owner: string,
  blocked: Effect.Effect<A, E, R>,
  meanwhile: Effect.Effect<unknown, WorkspaceError, Workspace>,
) =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const key = `item:${owner}`;
    const waiting = yield* Deferred.make<void>();

    const watched: WorkspaceService = {
      ...ws,
      exclusive: (name, effect) =>
        name === key
          ? Effect.andThen(Deferred.succeed(waiting, undefined), ws.exclusive(name, effect))
          : ws.exclusive(name, effect),
    };

    const fiber = yield* withItemLease("item", { id: owner }, () =>
      Effect.gen(function* () {
        const started = yield* Effect.forkChild(Effect.provideService(blocked, Workspace, watched));

        yield* Deferred.await(waiting);
        yield* meanwhile;

        return started;
      }),
    );

    return yield* Fiber.join(fiber);
  });

describe("videos kept on a video", () => {
  it.effect("reject an add for a newer video under an already kept id", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const source = yield* createItem({ title: "Before" });
      yield* changeKept(owner.id, { add: to(source.id) });
      yield* ws.remove(source.dir);
      yield* TestClock.adjust("1 minute");
      const replacement = yield* createItem({ title: "After", id: source.id });
      expect(
        yield* refusal(owner.id, { add: to(source.id, replacement.doc.created) }),
      ).toBeInstanceOf(Conflict);
      expect((yield* readKept(owner.id)).kept[0]?.pointer).toEqual(
        to(source.id, source.doc.created),
      );
    }),
  );

  it.effect.each([{ guarded: false }, { guarded: true }])(
    "reset replaces a symlink without touching its destination (guarded: $guarded)",
    ({ guarded }) =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const fs = yield* FileSystem.FileSystem;
        const owner = yield* createItem({ title: "Owner" });
        yield* ws.writeText("other.json", "untouched");
        yield* fs.symlink(yield* ws.abs("other.json"), yield* ws.abs(`${owner.dir}/pointers.json`));
        const match = guarded ? { owner: ownerOf(owner), kept: NO_REVISION } : undefined;
        yield* changeKept(owner.id, { reset: true }, match);
        expect(yield* ids(owner.id)).toEqual([]);
        expect(yield* ws.readText("other.json")).toBe("untouched");

        if (guarded) {
          const stale = yield* Effect.flip(changeKept(owner.id, { reset: true }, match));
          expect(stale._tag).toBe("StaleRevision");
          expect(stale).toMatchObject({ part: "kept" });
        }
      }),
  );

  it.effect("are kept whole, each once, up to five, in pointers.json beside item.yaml", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });

      yield* TestClock.adjust("1 minute");
      const first = yield* createItem({ title: "A" });
      const others = yield* videos("B", "C", "D", "E");
      const sixth = yield* createItem({ title: "F" });

      yield* changeKept(owner.id, { add: to(first.id) });
      yield* changeKept(owner.id, { add: to(first.id, first.doc.created) });

      expect(JSON.parse(yield* ws.readText(`${owner.dir}/pointers.json`))).toStrictEqual({
        version: 1,
        kept: [
          {
            pointer: to(first.id, first.doc.created),
            title: "A",
            added: "1970-01-01T00:01:00.000Z",
          },
        ],
      });

      yield* Effect.forEach(others, (video) => changeKept(owner.id, { add: to(video.id) }));

      expect(yield* refusal(owner.id, { add: to(sixth.id) })).toStrictEqual(
        new InvalidRequest({ message: "A video can keep up to 5 videos" }),
      );

      yield* changeKept(owner.id, { add: to(first.id) });
      expect(yield* ids(owner.id)).toStrictEqual([first.id, ...others.map((video) => video.id)]);

      yield* changeKept(owner.id, { remove: first.id });
      expect(
        yield* refusal(owner.id, {
          add: { ...to(sixth.id), part: { key: "whole", revision: "r1" } },
        }),
      ).toStrictEqual(new InvalidRequest({ message: "Only a whole video can be kept on a video" }));
    }),
  );

  it.effect("are taken off by id and relinked where they stood", () =>
    Effect.gen(function* () {
      const owner = yield* createItem({ title: "Owner" });
      const a = yield* createItem({ title: "A" });
      const b = yield* createItem({ title: "B" });
      const c = yield* createItem({ title: "C" });
      const d = yield* createItem({ title: "D" });

      yield* Effect.forEach([a, b, c], (video) => changeKept(owner.id, { add: to(video.id) }));

      yield* changeKept(owner.id, { remove: "nothing-kept" });
      yield* changeKept(owner.id, { relink: { from: b.id, to: to(d.id) } });
      expect(yield* ids(owner.id)).toStrictEqual([a.id, d.id, c.id]);

      yield* changeKept(owner.id, { relink: { from: a.id, to: to(c.id) } });
      expect(yield* ids(owner.id)).toStrictEqual([c.id, d.id]);

      yield* changeKept(owner.id, { remove: d.id });
      expect(yield* ids(owner.id)).toStrictEqual([c.id]);
    }),
  );

  it.effect("know a video by any spelling its folder opens by", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const fs = yield* FileSystem.FileSystem;
      const owner = yield* createItem({ title: "Owner" });
      const other = yield* createItem({ title: "Other" });
      const clip = yield* createItem({ title: "Clip", id: "clip영상" });

      // A disk that tells case apart opens each folder by one spelling only.
      if (!(yield* ws.exists("items/CLIP영상/item.yaml"))) return;

      yield* changeKept(owner.id, { add: to("CLIP영상") });
      yield* changeKept(owner.id, { relink: { from: "CLIP영상", to: to(other.id) } });
      expect(yield* ids(owner.id)).toStrictEqual([other.id]);

      yield* changeKept(owner.id, { add: to(clip.id) });
      yield* changeKept(owner.id, { remove: "CLIP영상" });
      expect(yield* ids(owner.id)).toStrictEqual([other.id]);

      yield* changeKept(owner.id, { add: to(clip.id) });
      yield* fs.rename(yield* ws.abs(clip.dir), yield* ws.abs("items/Clip영상"));
      yield* changeKept(owner.id, { add: to("Clip영상") });
      expect(yield* ids(owner.id)).toStrictEqual([other.id, "Clip영상"]);
    }),
  );

  it.effect("are unreadable when two spellings of one folder name two different videos", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const other = yield* createItem({ title: "Other" });
      const clip = yield* createItem({ title: "Clip", id: "clip영상" });

      // A disk that tells case apart opens each folder by one spelling only.
      if (!(yield* ws.exists("items/CLIP영상/item.yaml"))) return;

      const file = `${owner.dir}/pointers.json`;
      const alias = entryFor("CLIP영상", clip.doc.created, "Clip");
      const same = [alias, entryFor(clip.id, clip.doc.created, "Clip")];

      yield* ws.writeText(file, JSON.stringify({ version: 1, kept: same }));
      expect(yield* ids(owner.id)).toStrictEqual([clip.id]);

      const clashing = JSON.stringify({
        version: 1,
        kept: [
          { ...alias, pointer: to("CLIP영상", "2020-01-01T00:00:00.000Z") },
          ...same.slice(1),
          entryFor(other.id, other.doc.created, "Other"),
        ],
      });

      yield* ws.writeText(file, clashing);
      expect(yield* keptDetail(yield* getItem(owner.id))).toMatchObject({
        kept: [],
        keptError: expect.any(String),
      });
      expect(yield* keptOrEmpty(owner.id)).toStrictEqual({ version: 1, kept: [] });
      expect(yield* refusal(owner.id, { remove: other.id })).toBeInstanceOf(Conflict);
      expect(yield* ws.readText(file)).toBe(clashing);
    }),
  );

  it.effect.each([
    {
      spoiled: "deleted",
      failure: "NotFound" as const,
      spoil: (ws: WorkspaceService, dir: string) => ws.remove(dir),
    },
    {
      spoiled: "broken",
      failure: "WorkspaceError" as const,
      spoil: (ws: WorkspaceService, dir: string) => ws.writeText(`${dir}/item.yaml`, "title: ["),
    },
  ])("leave a video $spoiled while the change waited as it is", ({ failure, spoil }) =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const source = yield* createItem({ title: "Source" });

      const change = yield* Effect.result(
        whileLeased(owner.id, changeKept(owner.id, { add: to(source.id) }), spoil(ws, owner.dir)),
      );

      expect([
        Result.isFailure(change) ? change.failure._tag : "kept",
        yield* ws.exists(`${owner.dir}/pointers.json`),
      ]).toStrictEqual([failure, false]);
    }),
  );

  it.effect("are none on a scene, which can't keep any", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const source = yield* createItem({ title: "Source" });
      const scene = `${owner.id}/edits/scenes/abcdef12/1`;

      yield* ws.writeText(`items/${scene}/item.yaml`, "title: Scene 1\n");
      yield* ws.writeText(`items/${scene}/pointers.json`, "{}");

      expect(yield* readKept(scene)).toStrictEqual({ version: 1, kept: [] });
      expect(yield* refusal(scene, { add: to(source.id) })).toStrictEqual(
        new InvalidRequest({ message: "A scene has no videos kept on it" }),
      );

      const alias = `${owner.id}/EDITS/scenes/abcdef12/1`;

      if (!(yield* ws.exists(`items/${alias}/item.yaml`))) return;

      expect(yield* readKept(alias)).toStrictEqual({ version: 1, kept: [] });
      expect(yield* keptDetail(yield* getItem(alias))).toStrictEqual({});
    }),
  );

  it.effect("read as none for agents when the file is unreadable, until it is made again", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const source = yield* createItem({ title: "Source" });

      yield* ws.writeText(`${owner.dir}/pointers.json`, "{ not json");

      expect(yield* keptOrEmpty(owner.id)).toStrictEqual({ version: 1, kept: [] });
      expect(yield* refusal(owner.id, { add: to(source.id) })).toBeInstanceOf(Conflict);

      yield* changeKept(owner.id, { reset: true });
      yield* changeKept(owner.id, { add: to(source.id) });
      expect(yield* ids(owner.id)).toStrictEqual([source.id]);
    }),
  );

  it.effect("added together are all kept", () =>
    Effect.gen(function* () {
      const owner = yield* createItem({ title: "Owner" });
      const sources = yield* videos("A", "B", "C", "D", "E");

      yield* Effect.forEach(sources, (video) => changeKept(owner.id, { add: to(video.id) }), {
        concurrency: "unbounded",
      });

      expect((yield* ids(owner.id)).toSorted()).toStrictEqual(
        sources.map((video) => video.id).toSorted(),
      );
    }),
  );

  it.effect.each([{ name: "pointers.json" }, { name: "Pointers.json" }])(
    "stay as they are when a request's code is saved or put back ($name)",
    ({ name }) =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const owner = yield* createItem({ title: "Owner" });
        const list = listOf(yield* createItem({ title: "Kept" }));

        yield* ws.writeText(`${owner.dir}/scene.ts`, "export const before = 1;\n");
        yield* ws.writeText(`${owner.dir}/${name}`, list);

        yield* saveCodeTo(yield* getItem(owner.id), `${owner.dir}/edits/take/code`);
        expect(yield* ws.exists(`${owner.dir}/edits/take/code/scene.ts`)).toBe(true);
        expect(yield* ws.exists(`${owner.dir}/edits/take/code/${name}`)).toBe(false);

        const old = `${owner.dir}/edits/old/code`;
        yield* ws.writeText(`${old}/scene.ts`, "export const before = 0;\n");
        yield* ws.writeText(`${old}/${name}`, listOf(yield* createItem({ title: "Picked" })));

        yield* restoreCodeFrom(yield* getItem(owner.id), old);
        expect(yield* ws.readText(`${owner.dir}/scene.ts`)).toBe("export const before = 0;\n");
        expect(yield* ws.readText(`${owner.dir}/${name}`)).toBe(list);
      }),
  );

  it.effect("are what an edit request, not a comment, notes it was taken with", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const plain = yield* createItem({ title: "Plain" });
      const source = yield* createItem({ title: "Before" });

      yield* changeKept(owner.id, { add: to(source.id) });
      yield* ws.writeText(
        `${source.dir}/item.yaml`,
        JSON.stringify({ title: "After", created: source.doc.created }),
      );

      const edit = yield* acceptEdit(owner.id, { body: "Tighten it" });
      const comment = yield* addFeedback(owner.id, { body: "Nice" });
      const without = yield* acceptEdit(plain.id, { body: "Tighten it" });
      const stored = (yield* getItem(owner.id)).doc.feedback;

      expect(stored.find((entry) => entry.id === edit.feedback.id)?.keptObservations).toStrictEqual(
        [{ id: source.id, title: "After" }],
      );
      expect(Object.keys(comment.feedback)).not.toContain("keptObservations");
      expect(Object.keys(without.feedback)).not.toContain("keptObservations");
    }),
  );

  it.effect("are noted on an edit request as the item's lease finds them", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const before = yield* createItem({ title: "Before" });
      const after = yield* createItem({ title: "After" });

      yield* changeKept(owner.id, { add: to(before.id) });

      const { feedback } = yield* whileLeased(
        owner.id,
        acceptEdit(owner.id, { body: "Tighten it" }),
        ws.writeText(`${owner.dir}/pointers.json`, listOf(after)),
      );

      expect(feedback.keptObservations).toStrictEqual([{ id: after.id, title: "After" }]);
    }),
  );
});
