import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Deferred, Effect, FileSystem, Fiber, Ref } from "effect";

import type { CutfacError } from "../src/core/errors.ts";
import { mutateHistory, pushEntry, readHistory } from "../src/core/historyStore.ts";
import { type Item, createItem, getItem, mutateItem } from "../src/core/items.ts";
import { Workspace, type WorkspaceService } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { gate, otherProcess } from "./pointerPartSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("Spelling"));

const TITLE = "영상";

/** Whether the temp folder's volume opens a folder by either Unicode form of its name, as macOS does. */
function opensBothForms() {
  const dir = mkdtempSync(join(tmpdir(), "cutfac-spelling-"));

  try {
    mkdirSync(join(dir, TITLE.normalize("NFC")));

    return existsSync(join(dir, TITLE.normalize("NFD")));
  } finally {
    rmSync(dir, { recursive: true });
  }
}

/** Where the disk tells the two forms apart they name two folders, so there is nothing to share. */
const liveWhereFormsAlias: typeof it.live = opensBothForms()
  ? it.live
  : (name) => test.skip(`${name} (skipped: the temp volume tells Unicode forms apart)`, () => {});

interface Store {
  readonly name: string;
  /** Adds `line` to what the store keeps, once `hold` lets it. */
  readonly add: (
    item: Item,
    line: string,
    hold?: Effect.Effect<void>,
  ) => Effect.Effect<unknown, CutfacError, Workspace>;
  readonly lines: (id: string) => Effect.Effect<ReadonlyArray<string>, CutfacError, Workspace>;
}

const ITEM_YAML: Store = {
  name: "item.yaml",
  add: (item, line, hold = Effect.void) =>
    mutateItem(item.id, (doc) =>
      Effect.as(hold, {
        ...doc,
        notes: doc.notes === undefined ? line : `${doc.notes}\n${line}`,
      }),
    ),
  lines: (id) => Effect.map(getItem(id), ({ doc }) => doc.notes?.split("\n") ?? []),
};

const HISTORY: Store = {
  name: "history",
  add: (item, line, hold = Effect.void) =>
    mutateHistory(item, (doc, save) =>
      Effect.andThen(
        hold,
        save(pushEntry(doc, { kind: "details", id: line, at: "", before: {}, after: {} })),
      ),
    ),
  lines: (id) =>
    Effect.map(Effect.flatMap(getItem(id), readHistory), ({ entries }) =>
      entries.map((entry) => entry.id),
    ),
};

interface Callers {
  readonly first: WorkspaceService;
  readonly second: WorkspaceService;
  /** Done once the second caller waits for a lock the first holds. */
  readonly waits: Effect.Effect<void>;
}

/** Two callers in this process, sharing its in-memory locks. */
const oneProcess = Effect.fnUntraced(function* (ws: WorkspaceService) {
  const taken = yield* Ref.make<ReadonlySet<string>>(new Set());
  const asked = yield* Deferred.make<void>();

  const first: WorkspaceService = {
    ...ws,
    exclusive: (key, effect) =>
      Effect.andThen(
        Ref.update(taken, (keys) => new Set([...keys, key])),
        ws.exclusive(key, effect),
      ),
  };

  const second: WorkspaceService = {
    ...ws,
    exclusive: (key, effect) =>
      Effect.andThen(
        Effect.flatMap(Ref.get(taken), (keys) =>
          keys.has(key) ? Deferred.succeed(asked, undefined) : Effect.void,
        ),
        ws.exclusive(key, effect),
      ),
  };

  return { first, second, waits: Deferred.await(asked) } satisfies Callers;
});

/** The second caller in another process, sharing only the lock files. */
const twoProcesses = Effect.fnUntraced(function* (ws: WorkspaceService) {
  const busy = yield* Deferred.make<void>();

  return {
    first: ws,
    second: otherProcess(ws, Deferred.succeed(busy, undefined)),
    waits: Deferred.await(busy),
  } satisfies Callers;
});

/**
 * The first caller misses the item's item.yaml, which comes back the first time it looks inside the
 * item's folder, once it holds the lock.
 */
const missingItemYaml = Effect.fnUntraced(function* (ws: WorkspaceService, item: Item) {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* ws.abs(`${item.dir}/item.yaml`);
  const away = yield* Ref.make(true);
  const callers = yield* oneProcess(ws);

  yield* fs.rename(file, `${file}.away`);

  const back = Effect.flatMap(Ref.getAndSet(away, false), (missing) =>
    missing ? Effect.orDie(fs.rename(`${file}.away`, file)) : Effect.void,
  );

  return {
    ...callers,
    first: {
      ...callers.first,
      exists: (path) =>
        Effect.andThen(path.startsWith(`${item.dir}/`) ? back : Effect.void, ws.exists(path)),
    },
  } satisfies Callers;
});

/** Waits for `point`, failing with what `fiber` failed with if it ends first. */
const until = <E>(point: Effect.Effect<void>, fiber: Fiber.Fiber<unknown, E>) =>
  Effect.raceFirst(point, Effect.asVoid(Fiber.join(fiber)));

/** `first` adds its line held open until `second` waits for its lock; then both finish. */
const contend = Effect.fnUntraced(function* (
  store: Store,
  { first, second, waits }: Callers,
  [firstItem, secondItem]: readonly [Item, Item],
) {
  const adding = yield* gate();

  const one = yield* Effect.forkChild(
    Effect.provideService(store.add(firstItem, "first", adding.hold), Workspace, first),
  );

  yield* until(adding.reached, one);

  const two = yield* Effect.forkChild(
    Effect.provideService(store.add(secondItem, "second"), Workspace, second),
  );

  yield* Effect.raceFirst(Effect.asVoid(Fiber.await(two)), waits);
  yield* adding.release;
  yield* Fiber.join(one);
  yield* Fiber.join(two);
});

/** A Korean-titled video as created, and as named by its id in the other Unicode form. */
const twoSpellings = Effect.gen(function* () {
  const video = yield* createItem({ title: TITLE });

  return [video, yield* getItem(video.id.normalize("NFD"))] as const;
});

describe("a video named in both Unicode forms", () => {
  for (const [store, where, callers] of [
    [ITEM_YAML, "in one process", oneProcess],
    [ITEM_YAML, "from two processes", twoProcesses],
    [HISTORY, "in one process", oneProcess],
  ] as const) {
    liveWhereFormsAlias(`takes one ${store.name} lock, so changes ${where} both land`, () =>
      Effect.gen(function* () {
        const spellings = yield* twoSpellings;

        yield* contend(store, yield* callers(yield* Workspace), spellings);

        expect(yield* store.lines(spellings[0].id)).toStrictEqual(["first", "second"]);
      }),
    );
  }

  for (const store of [ITEM_YAML, HISTORY]) {
    liveWhereFormsAlias(
      `takes one ${store.name} lock by its folder's name, even for a caller that missed item.yaml`,
      () =>
        Effect.gen(function* () {
          const [composed, decomposed] = yield* twoSpellings;
          const callers = yield* missingItemYaml(yield* Workspace, decomposed);

          yield* contend(store, callers, [decomposed, composed]);

          expect(yield* store.lines(composed.id)).toStrictEqual(["first", "second"]);
        }),
    );
  }
});
