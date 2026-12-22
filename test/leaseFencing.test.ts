import { expect } from "bun:test";

import { Context, Deferred, Effect, Fiber, Layer, Option, Ref, Result } from "effect";

import { withFilmLockWaiting } from "../src/core/compositionEdits.ts";
import { loadFilm, saveFilm, withFilmLock } from "../src/core/compositionStore.ts";
import { pickVariant, requestEdit } from "../src/core/edits.ts";
import { saveVariant } from "../src/core/editVariants.ts";
import { Conflict, WorkspaceError } from "../src/core/errors.ts";
import { staleRevision } from "../src/core/itemRevision.ts";
import { addFeedback, createItem, getItem } from "../src/core/items.ts";
import { canvasOf } from "../src/core/planningCanvas.ts";
import { loadPlanning } from "../src/core/planningFile.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import { addReferences, itemReferences } from "../src/core/references.ts";
import { checkStyleFrames, chooseStyleFrame, readStyleCheck } from "../src/core/styleCheckStore.ts";
import { Workspace, type WorkspaceService } from "../src/core/workspace.ts";
import { STATE_DIR } from "../src/core/workspaceRoot.ts";
import { testEffect } from "./effect.ts";
import { itemFiles } from "./itemFiles.ts";
import { film, frame, image, shot } from "./styleFrameFixtures.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("fencing"));

const takeover = Effect.fnUntraced(function* <A, E, R, B, E2, R2>(
  folder: string,
  old: Effect.Effect<A, E, R>,
  override: (ws: WorkspaceService, pause: Effect.Effect<void>) => Partial<WorkspaceService>,
  newer: Effect.Effect<B, E2, R2>,
) {
  const ws = yield* Workspace;
  const second = Context.get(yield* Layer.build(Workspace.layer(ws.root)), Workspace);
  const entered = yield* Deferred.make<void>();
  const resume = yield* Deferred.make<void>();
  const pause = Effect.andThen(Deferred.succeed(entered, undefined), Deferred.await(resume));

  const holder = yield* old.pipe(
    Effect.provideService(Workspace, { ...ws, ...override(ws, pause) }),
    Effect.result,
    Effect.forkScoped,
  );

  yield* Effect.raceFirst(
    Deferred.await(entered),
    Effect.andThen(Fiber.await(holder), Effect.die("The first writer did not reach publication")),
  );
  const locks = `${STATE_DIR}/${folder}`;
  const held = (yield* second.list(locks)).filter((file) => file.name.endsWith(".lock"));
  expect(held).toHaveLength(1);
  yield* second.remove(`${locks}/${held[0]!.name}`);
  yield* newer.pipe(Effect.provideService(Workspace, second));
  yield* Deferred.succeed(resume, undefined);
  const result = yield* Fiber.join(holder);
  expect(Result.isFailure(result) && result.failure).toBeInstanceOf(Conflict);
});

const addNote = (id: string, text: string, ifMatch?: { owner: string; planning: string }) =>
  changePlanning(
    id,
    {
      kind: "canvas",
      ops: [{ op: "add", item: { kind: "note", id: text, x: 0, y: 0, text } }],
    },
    ifMatch,
  );

it.live("an expired planning writer cannot erase a newer canvas", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Plan" });
    yield* addNote(item.id, "base");
    yield* takeover(
      "planning",
      addNote(item.id, "old"),
      (ws, pause) => ({
        readText: (path) =>
          ws
            .readText(path)
            .pipe(Effect.tap(() => (path === `${item.dir}/planning.json` ? pause : Effect.void))),
      }),
      addNote(item.id, "newer"),
    );
    expect(canvasOf(yield* readPlanning(item)).items.map((note) => note.id)).toEqual([
      "base",
      "newer",
    ]);
  }),
);

it.live("feedback changed during the absent-plan check prevents materializing an old book", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Derived" });
    const { revision } = yield* loadPlanning(item);
    const file = `${item.dir}/planning.json`;

    const change = yield* Effect.cached(
      addFeedback(item.id, { body: "New reply" }).pipe(
        Effect.provideService(Workspace, ws),
        Effect.orDie,
      ),
    );

    const result = yield* addNote(item.id, "late", {
      owner: item.doc.created ?? "",
      planning: revision,
    }).pipe(
      Effect.provideService(Workspace, {
        ...ws,
        exists: (path) =>
          path === file ? Effect.andThen(change, ws.exists(path)) : ws.exists(path),
      }),
      Effect.result,
    );

    const current = yield* getItem(item.id);
    expect(Result.isFailure(result) && result.failure).toStrictEqual(
      staleRevision("planning", `derived:${current.revision}`),
    );
    expect(yield* ws.exists(file)).toBe(false);
  }),
);

it.live("an expired film writer cannot replace a newer film or roll its review back", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Film" });
    const base = film([{ id: "s", frames: 30, background: "#112233", layers: [] }]);
    const revision = yield* saveFilm(item, base, undefined);
    const { item: current } = yield* requestEdit(item.id, { body: "Two takes", variants: 2 });
    const newer = { ...base, width: 540 };
    const saved = yield* Deferred.make<Record<string, string>>();
    yield* takeover(
      "compositions",
      saveFilm(current, { ...base, height: 960 }, revision),
      (ws, pause) => ({
        writeText: (path, text) =>
          ws
            .writeText(path, text)
            .pipe(Effect.andThen(path.endsWith("/compositions/review.json") ? pause : Effect.void)),
      }),
      Effect.gen(function* () {
        yield* saveFilm(current, newer, revision);
        yield* Deferred.succeed(saved, yield* itemFiles(item.id));
      }),
    );
    expect(yield* loadFilm(item)).toEqual(newer);
    expect(yield* itemFiles(item.id)).toEqual(yield* Deferred.await(saved));
  }),
);

it.live("a waiting film lock reports a lost lease as Conflict without replaying the work", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Waiting" });
    const runs = yield* Ref.make(0);
    const file = `${item.dir}/notes.txt`;
    const write = (text: string) => Effect.flatMap(Workspace, (ws) => ws.writeText(file, text));

    yield* takeover(
      "compositions",
      withFilmLockWaiting(
        item,
        Effect.gen(function* () {
          yield* Ref.update(runs, (n) => n + 1);
          yield* write("started");
          yield* write("finished");
        }),
      ),
      (ws, pause) => ({
        writeText: (path, text) =>
          Effect.andThen(ws.writeText(path, text), path === file ? pause : Effect.void),
      }),
      withFilmLock(item, write("newer")),
    );
    expect(yield* Ref.get(runs)).toBe(1);
  }),
);

it.live("a pick that loses the film lease cannot overwrite the newer pick's media", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const { id, dir } = yield* createItem({ title: "Pick" });
    const media = `${dir}/clip.mp4`;
    yield* ws.writeText(media, "original");

    const { feedback } = yield* requestEdit(id, {
      body: "Try two",
      media: "clip.mp4",
      variants: 2,
    });

    yield* ws.writeText(media, "old");
    const { variant: old } = yield* saveVariant(id, feedback.id, "Old");
    yield* ws.writeText(media, "newer");
    const { variant: newer } = yield* saveVariant(id, feedback.id, "Newer");

    yield* takeover(
      "compositions",
      pickVariant(id, feedback.id, old.id),
      (first, pause) => ({
        copy: (from, to) =>
          Effect.andThen(first.copy(from, to), from === `${dir}/${old.file}` ? pause : Effect.void),
      }),
      pickVariant(id, feedback.id, newer.id),
    );
    expect(yield* ws.readText(media)).toBe("newer");
  }),
);

const picked = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "Style" });

  const plan = {
    title: "Dawn",
    why: "Sunrise",
    shots: [shot("sun", frame([image("orb", 90, 90, 90, 90)]))],
  };

  const { feedback } = yield* requestEdit(item.id, {
    body: "Produce",
    creative: { kind: "produce", plan },
  });

  const choice = { production: feedback.id, shot: "sun", frame: 12 };
  yield* chooseStyleFrame(item.id, choice);

  return { item, choice };
});

it.live("an expired style check cannot overwrite a more recent choice", () =>
  Effect.gen(function* () {
    const { item, choice } = yield* picked();
    yield* takeover(
      "compositions",
      checkStyleFrames(item.id, choice.production),
      (ws, pause) => ({
        readText: (path) =>
          ws
            .readText(path)
            .pipe(Effect.tap(() => (path.endsWith("/check.json") ? pause : Effect.void))),
      }),
      chooseStyleFrame(item.id, { ...choice, frame: 24 }),
    );
    expect(
      Option.getOrThrow(yield* readStyleCheck(item, choice.production)).shots[0],
    ).toMatchObject({ frame: 24, by: "user" });
  }),
);

it.live("an unreadable style check fails closed instead of forgetting the user's frame", () =>
  Effect.gen(function* () {
    const { item, choice } = yield* picked();
    const before = yield* itemFiles(item.id);
    const ws = yield* Workspace;

    const broken = {
      ...ws,
      readText: (path: string) =>
        path.endsWith("/check.json")
          ? Effect.fail(new WorkspaceError({ message: "Transient read failure" }))
          : ws.readText(path),
    };

    for (const write of [
      Effect.asVoid(checkStyleFrames(item.id, choice.production)),
      Effect.asVoid(chooseStyleFrame(item.id, { ...choice, frame: 30 })),
    ]) {
      const result = yield* write.pipe(Effect.provideService(Workspace, broken), Effect.result);
      expect(Result.isFailure(result) && result.failure).toBeInstanceOf(WorkspaceError);
      expect(yield* itemFiles(item.id)).toEqual(before);
    }
  }),
);

it.live("a references writer that lost its lease cannot take a newer file's name", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "References" });
    const folder = itemReferences(item);
    const root = `${item.dir}/references`;

    const add = Effect.fnUntraced(function* (name: string) {
      yield* ws.writeText(name, name);

      return yield* addReferences(folder, [{ source: yield* ws.abs(name), path: "image.png" }]);
    });

    yield* takeover(
      "references",
      add("old"),
      (first, pause) => ({
        list: (path) =>
          first.list(path).pipe(Effect.tap(() => (path === root ? pause : Effect.void))),
      }),
      add("newer"),
    );
    expect(yield* ws.readText(`${root}/image.png`)).toBe("newer");
  }),
);
