import { expect } from "bun:test";

import { Effect, FileSystem } from "effect";

import {
  assetFile,
  pinSource,
  publishSource,
  stageSource,
} from "../src/core/compositionRevision.ts";
import { Conflict, InvalidRequest, WorkspaceError } from "../src/core/errors.ts";
import { Workspace, type WorkspaceService } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("source pin"));

const item = { dir: "items/card" };

const src = "review/card.png";

const file = `${item.dir}/${src}`;

const missing = new InvalidRequest({ message: "Missing artwork image " + src });

const assetsOf = Effect.fnUntraced(function* () {
  const ws = yield* Workspace;
  const fs = yield* FileSystem.FileSystem;

  return yield* fs
    .readDirectory(yield* ws.abs(`${item.dir}/history/compositions/assets`))
    .pipe(Effect.orElseSucceed(() => []));
});

/** A workspace whose first hash of the source fails with `failure`, after running `meanwhile`. */
const failingDigest = (
  ws: WorkspaceService,
  meanwhile: Effect.Effect<void, WorkspaceError>,
  failure: WorkspaceError,
): WorkspaceService => {
  let failed = false;

  return {
    ...ws,
    digest: (rel) => {
      if (rel !== file || failed) return ws.digest(rel);
      failed = true;

      return Effect.andThen(meanwhile, Effect.fail(failure));
    },
  };
};

it.effect("a source swapped while it is copied leaves nothing under its checked digest", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;

    yield* ws.writeText(file, "approved card");
    const stamp = yield* ws.identity(file);
    const digest = yield* ws.digest(file);
    let swapped = false;

    const swapping: WorkspaceService = {
      ...ws,
      importFile: (source, to) =>
        Effect.gen(function* () {
          if (!swapped) {
            swapped = true;
            yield* ws.writeText(file, "another card");
          }

          yield* ws.importFile(source, to);
        }),
    };

    const failure = yield* Effect.flip(
      pinSource(item, src, stamp).pipe(Effect.provideService(Workspace, swapping)),
    );

    expect(swapped).toBe(true);
    expect(failure).toBeInstanceOf(Conflict);
    expect(yield* ws.exists(`${item.dir}/${assetFile(digest, src)}`)).toBe(false);
    expect(yield* assetsOf()).toEqual([]);
  }),
);

it.effect("a second publish of the same pin keeps the file a reader already opened", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;

    yield* ws.writeText(file, "approved card");
    const stamp = yield* ws.identity(file);
    const first = yield* stageSource(item, src, stamp);
    const second = yield* stageSource(item, src, stamp);

    yield* publishSource(first);
    const opened = yield* ws.identity(first.pin);

    yield* publishSource(second);

    expect(yield* ws.identity(first.pin)).toBe(opened);
    expect(yield* ws.digest(first.pin)).toBe(first.digest);
    expect(yield* assetsOf()).toEqual([`${first.digest}.png`]);
  }),
);

it.effect("a source changed while it is hashed is a conflict, not a missing image", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;

    yield* ws.writeText(file, "approved card");
    const stamp = yield* ws.identity(file);
    const expected = yield* ws.digest(file);

    const changing = failingDigest(
      ws,
      ws.writeText(file, "another card"),
      new WorkspaceError({ message: `${file} changed while it was being read` }),
    );

    const failure = yield* Effect.flip(
      stageSource(item, src, stamp, { expected, missing }).pipe(
        Effect.provideService(Workspace, changing),
      ),
    );

    expect(failure).toBeInstanceOf(Conflict);
    expect(failure.message).toBe(`${src} changed. Read the film and try again.`);
  }),
);

it.effect("a read failure on an unchanged source keeps its own error", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;

    yield* ws.writeText(file, "approved card");
    const stamp = yield* ws.identity(file);
    const expected = yield* ws.digest(file);
    const unreadable = new WorkspaceError({ message: `Could not hash ${file}` });

    const failure = yield* Effect.flip(
      stageSource(item, src, stamp, { expected, missing }).pipe(
        Effect.provideService(Workspace, failingDigest(ws, Effect.void, unreadable)),
      ),
    );

    expect(failure).toBe(unreadable);
  }),
);
