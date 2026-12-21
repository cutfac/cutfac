import { Crypto, Deferred, Effect, FileSystem, Fiber, Schema } from "effect";

import { type Composition, defineScene, defineVideo } from "../src/core/composition.ts";
import type { Scene } from "../src/core/compositionScene.ts";
import { saveFilm } from "../src/core/compositionStore.ts";
import { type Item, addFeedback, createItem, getItem } from "../src/core/items.ts";
import { PointerExcerpt } from "../src/core/pointerParts.ts";
import type { FeedbackInput, ItemPointer, PointerPart } from "../src/core/schema.ts";
import { Workspace, type WorkspaceService } from "../src/core/workspace.ts";
import { scene as beat, plan, video } from "./cutFixtures.ts";

export const scene = (id: string, background: string, layers: Scene["layers"] = []) =>
  defineScene({ id, frames: 30, background, layers });

export const filmOf = (...scenes: Scene[]) =>
  defineVideo({
    version: 1,
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    output: "Master.mp4",
    scenes,
  });

export const film = filmOf(
  scene("scene-01", "#111111"),
  scene("scene-02", "#222222"),
  scene("scene-03", "#333333"),
);

/** A video with a saved film, and the revision it was saved at. */
export const editable = Effect.fnUntraced(function* (title: string, made: Composition = film) {
  const created = yield* createItem({ title });
  const revision = yield* saveFilm(created, made, undefined);

  return { item: yield* getItem(created.id), revision };
});

export const storyFilm = video([
  beat("first"),
  beat("intro", 60),
  beat("hero", 60),
  beat("end"),
  beat("extra"),
]);

export const storySource = Effect.fnUntraced(function* (made = storyFilm) {
  const owner = yield* createItem({ title: "Owner" });
  const { item, revision } = yield* editable("B", made);

  const { feedback, item: b } = yield* addFeedback(item.id, {
    body: "Make this video",
    creative: { kind: "produce", plan: plan("first", "intro", "hero", "end", "absent") },
  });

  const production = feedback.id;
  const shot = { production, shot: "hero", number: 3 };
  const cut = { key: "cut", revision, timecode: 3, end: 5, shot };

  const rest = [
    { shot: "hero", number: 3 },
    { shot: "end", number: 4 },
  ];

  const several = {
    key: "many",
    revision,
    timecode: 1,
    end: 6,
    shot: { production, shot: "intro", number: 2, rest },
  };

  return { owner, b, revision, cut, several };
});

export const whole = (source: Item): ItemPointer => ({
  kind: "item",
  item: { id: source.id, created: source.doc.created! },
});

export const partOf = (source: Item, part: PointerPart): ItemPointer => ({
  ...whole(source),
  part,
});

export const ask = (
  owner: Item,
  pointers: ReadonlyArray<ItemPointer>,
  more: Partial<FeedbackInput> = {},
) => addFeedback(owner.id, { body: "Like this", pointers, ...more });

export const refusal = (owner: Item, pointers: ReadonlyArray<ItemPointer>) =>
  Effect.flip(ask(owner, pointers));

/** The request folders under the owner, by name. */
export const requestFolders = (ws: WorkspaceService, owner: Item) =>
  Effect.map(ws.list(`${owner.dir}/edits`), (entries) => entries.map(({ name }) => name));

/** The folders left where requests stage their parts' files before the video is locked. */
export const stagingLeft = (ws: WorkspaceService) =>
  Effect.map(ws.list(".cutfac/pointer-staging"), (entries) => entries.map(({ name }) => name));

/** The folder a request keeps a part's files in, relative to the owner item. */
export const evidenceOf = (feedbackId: string, key: string) =>
  `edits/${feedbackId}/pointers/${key}`;

/** A point an effect waits at: `hold` waits there until `release`; `reached` waits for `hold`. */
export const gate = Effect.fnUntraced(function* () {
  const reached = yield* Deferred.make<void>();
  const released = yield* Deferred.make<void>();

  return {
    hold: Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(released)),
    reached: Deferred.await(reached),
    release: Deferred.succeed(released, undefined),
  };
});

/** Run `effect` on a fiber that `hold` stops at, interrupt it there, then let it go on. */
export const interruptedAt = Effect.fnUntraced(function* <A, E, R>(
  effect: (hold: Effect.Effect<void>) => Effect.Effect<A, E, R>,
) {
  const { hold, reached, release } = yield* gate();
  const fiber = yield* Effect.forkChild(effect(hold));

  yield* reached;
  yield* Effect.sync(() => fiber.interruptUnsafe());
  yield* release;

  return yield* Fiber.await(fiber);
});

/**
 * The workspace as another process sees it, sharing no in-memory lock with this one; `busy` is
 * told when it finds an item locked.
 */
export const otherProcess = (ws: WorkspaceService, busy: Effect.Effect<unknown>) => ({
  ...ws,
  exclusive: <A, E, R>(_key: string, effect: Effect.Effect<A, E, R>) => effect,
  claimFolder: (path: string) =>
    Effect.tap(ws.claimFolder(path), (made) =>
      made || !path.endsWith(".lock") ? Effect.void : busy,
    ),
});

/**
 * A crypto whose next few UUIDs all give this request id before random ones again, so the id is
 * offered to a new request even after the folder for its staged files took one.
 */
export const idsFrom = Effect.fnUntraced(function* (id: string, times = 3) {
  const crypto = yield* Crypto.Crypto;
  const queued = Array.from({ length: times }, () => `${id}-0000-4000-8000-000000000000`);

  // SAFETY: only the default hex form is asked for; the bytes form goes to the real crypto.
  const randomUUIDv4 = ((options?: { readonly format?: "hex" | "bytes" | undefined }) => {
    const next = queued.shift();

    return next === undefined ? crypto.randomUUIDv4(options) : Effect.succeed(next);
  }) as Crypto.Crypto["randomUUIDv4"];

  return { crypto: { ...crypto, randomUUIDv4 }, unused: () => queued.length };
});

export const excerptAt = Effect.fnUntraced(function* (owner: Item, path: string) {
  const ws = yield* Workspace;
  const text = yield* ws.readText(`${owner.dir}/${path}`);

  return yield* Schema.decodeEffect(Schema.fromJsonString(PointerExcerpt))(text);
});

/** Every path under `dir` with a SHA-256 of each file's bytes. */
export const snapshot = Effect.fnUntraced(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* (yield* Workspace).abs(dir);
  const names = (yield* fs.readDirectory(root, { recursive: true })).toSorted();

  return yield* Effect.forEach(names, (name) =>
    Effect.gen(function* () {
      const info = yield* fs.stat(`${root}/${name}`);

      if (info.type !== "File") return [name, info.type] as const;
      const bytes = yield* fs.readFile(`${root}/${name}`);

      return [name, new Bun.CryptoHasher("sha256").update(bytes).digest("hex")] as const;
    }),
  );
});
