import { expect } from "bun:test";
import { EventEmitter } from "node:events";
import path from "node:path";

import {
  Context,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  PlatformError,
  Ref,
  Stream,
} from "effect";

import { AppState } from "../electron/appState.ts";
import { changingWorkspace, watchDownloadDocument } from "../electron/boardDocument.ts";
import { Downloads } from "../electron/downloads.ts";
import { platform } from "../electron/platform.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(Layer.merge(platform, AppState.layer));

const setup = Effect.fn("test.downloads")(function* (
  dialog: Effect.Effect<void> = Effect.void,
  select: (suggestion: string, target: string) => string = (_, target) => target,
) {
  const fs = yield* FileSystem.FileSystem;
  const app = yield* AppState;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-download-" });
  const root = path.join(dir, "work");
  const target = path.join(dir, "renamed.mp4");
  const suggestions: string[] = [];
  const revealed: string[] = [];

  yield* Ref.set(app.workspace, Option.some(root));
  yield* fs.makeDirectory(root);
  yield* fs.writeFileString(path.join(root, "source.mp4"), "video");

  const layer = Downloads.layer({
    downloads: () => dir,
    choose: (suggestion) =>
      Effect.gen(function* () {
        suggestions.push(suggestion);
        yield* dialog;

        return Option.some(select(suggestion, target));
      }),
    reveal: (file) => revealed.push(file),
  });

  const service = Context.get(yield* Layer.build(layer), Downloads);

  const run = Effect.runSyncWith(
    Context.add(yield* Effect.context<AppState>(), Downloads, service),
  );

  const choose = Effect.gen(function* () {
    const selection = yield* service.choose(1, "../suggestion.mp4");

    if (!selection) return yield* Effect.die("missing choice");

    return selection.token;
  });

  const copy = (token: string) => service.copy(1, token, "source.mp4");

  return { app, dir, root, fs, target, service, suggestions, revealed, choose, copy, run };
});

it.live("a dialog grants its own window one copy, then only a Finder reveal", () =>
  Effect.gen(function* () {
    const { service, suggestions, dir, target, revealed, fs, copy } = yield* setup();
    const choice = yield* service.choose(1, "../suggestion.mp4");

    if (!choice) return yield* Effect.die("missing choice");

    expect(choice.name).toBe("renamed.mp4");
    expect(suggestions).toEqual([path.join(dir, "suggestion.mp4")]);
    yield* Effect.flip(service.reveal(1, choice.token));
    yield* Effect.flip(copy(target));
    yield* Effect.flip(service.copy(2, choice.token, "source.mp4"));
    yield* copy(choice.token);
    yield* Effect.flip(copy(choice.token));
    yield* Effect.flip(service.reveal(2, choice.token));
    expect(yield* fs.readFileString(target)).toBe("video");
    expect(revealed).toEqual([]);
    yield* service.reveal(1, choice.token);
    expect(revealed).toEqual([target]);
  }),
);

it.live("a pending export reserves the selected destination until cancellation", () =>
  Effect.gen(function* () {
    const { service, choose, copy, target, fs } = yield* setup();
    const token = yield* choose;
    const collision = yield* Effect.flip(service.choose(1, "different.mp4"));

    expect(collision.message).toContain("Another export");
    yield* service.cancel(1, token);
    yield* Effect.flip(copy(token));
    yield* copy(yield* choose);
    expect(yield* fs.readFileString(target)).toBe("video");
  }),
);

it.live("a full document refuses another dialog without evicting the oldest grant", () =>
  Effect.gen(function* () {
    const { service, suggestions, copy, fs, dir } = yield* setup(Effect.void, (name) => name);
    const oldest = yield* service.choose(1, "oldest.mp4");

    if (!oldest) return yield* Effect.die("missing choice");

    for (let index = 1; index < 16; index++) yield* service.choose(1, `${index}.mp4`);

    yield* Effect.flip(service.choose(1, "extra.mp4"));
    expect(suggestions).toHaveLength(16);
    yield* copy(oldest.token);
    expect(yield* fs.readFileString(path.join(dir, "oldest.mp4"))).toBe("video");
    expect((yield* service.choose(1, "extra.mp4"))?.name).toBe("extra.mp4");
  }),
);

it.live("a new export never overwrites a file created during rendering", () =>
  Effect.gen(function* () {
    const { choose, copy, fs, target, dir } = yield* setup();
    const token = yield* choose;
    yield* fs.writeFileString(target, "another writer");
    const failure = yield* Effect.flip(copy(token));

    expect(failure.message).toContain("already exists");
    expect(yield* fs.readFileString(target)).toBe("another writer");
    expect((yield* fs.readDirectory(dir)).toSorted()).toEqual(["renamed.mp4", "work"]);
  }),
);

const diskFailure = (
  method: string,
  code: string,
  reason: PlatformError.SystemErrorTag = "Unknown",
) =>
  PlatformError.systemError({
    _tag: reason,
    module: "FileSystem",
    method,
    cause: Object.assign(new Error(code), { code }),
  });

it.live("an interrupted stream closes its output before removing the partial file", () =>
  Effect.gen(function* () {
    const { choose, copy, fs, dir, target } = yield* setup();
    const closed = yield* Ref.make(false);

    const interrupted = Effect.gen(function* () {
      expect(yield* fs.readFileString(target)).toBe("video");
      expect((yield* fs.readDirectory(dir)).toSorted()).toEqual(["renamed.mp4", "work"]);

      return yield* diskFailure("read", "EIO");
    });

    const usb: FileSystem.FileSystem = {
      ...fs,
      open: (file, options) =>
        Effect.andThen(
          Effect.addFinalizer(() => Ref.set(closed, true)),
          fs.open(file, options),
        ),
      remove: (file, options) =>
        Effect.gen(function* () {
          if (!(yield* Ref.get(closed))) return yield* diskFailure("remove", "EBUSY");

          yield* fs.remove(file, options);
        }),
      stream: (file) => Stream.concat(fs.stream(file), Stream.fromEffect(interrupted)),
    };

    const failure = yield* copy(yield* choose).pipe(
      Effect.provideService(FileSystem.FileSystem, usb),
      Effect.flip,
    );

    expect(failure.message).toBe("Can't save to this location");
    expect(yield* fs.readDirectory(dir)).toEqual(["work"]);
  }),
);

it.live(
  "a reload keeps a streaming destination reserved until the old writer finishes cleanup",
  () =>
    Effect.gen(function* () {
      const { service, choose, copy, fs, target } = yield* setup();
      const paused = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();

      const nextChunk = Effect.gen(function* () {
        yield* Deferred.succeed(paused, undefined);
        yield* Deferred.await(resume);

        return new TextEncoder().encode("second chunk");
      });

      const slow: FileSystem.FileSystem = {
        ...fs,
        stream: () =>
          Stream.succeed(new TextEncoder().encode("first chunk")).pipe(
            Stream.concat(Stream.fromEffect(nextChunk)),
            Stream.concat(Stream.fromEffect(Effect.die("revoked writer read a third chunk"))),
          ),
      };

      const writer = yield* copy(yield* choose).pipe(
        Effect.provideService(FileSystem.FileSystem, slow),
        Effect.flip,
        Effect.forkChild,
      );

      yield* Deferred.await(paused);
      expect(yield* fs.readFileString(target)).toBe("first chunk");
      yield* service.revoke;
      yield* service.revoke;
      const collision = yield* Effect.flip(service.choose(1, "new.mp4"));
      expect(collision.message).toContain("Another export");
      yield* Deferred.succeed(resume, undefined);
      yield* Fiber.join(writer);
      expect(yield* fs.exists(target)).toBe(false);
      yield* copy(yield* choose);
      expect(yield* fs.readFileString(target)).toBe("video");
    }),
);

for (const identity of ["real", "missing", "zero"] as const) {
  const metadata = (info: FileSystem.File.Info) =>
    identity === "real"
      ? info
      : { ...info, ino: identity === "zero" ? Option.some(0) : Option.none<number>() };

  it.live(`cleanup never unlinks a replacement with a ${identity} inode`, () =>
    Effect.gen(function* () {
      const { choose, copy, fs, dir, target } = yield* setup();
      const replacement = path.join(dir, "other.mp4");
      yield* fs.writeFileString(replacement, "another writer");

      const replaced = Effect.gen(function* () {
        yield* fs.rename(replacement, target);

        return yield* diskFailure("read", "EIO");
      });

      const interrupted: FileSystem.FileSystem = {
        ...fs,
        stat: (file) => Effect.map(fs.stat(file), metadata),
        open: (file, options) =>
          Effect.map(fs.open(file, options), (output) =>
            Object.defineProperty(output, "stat", { value: Effect.map(output.stat, metadata) }),
          ),
        stream: (file) => Stream.concat(fs.stream(file), Stream.fromEffect(replaced)),
      };

      yield* copy(yield* choose).pipe(
        Effect.provideService(FileSystem.FileSystem, interrupted),
        Effect.flip,
      );
      expect(yield* fs.readFileString(target)).toBe("another writer");
    }),
  );
}

it.live("Replace applies only to the version present at the dialog", () =>
  Effect.gen(function* () {
    const { choose, copy, fs, target } = yield* setup();
    yield* fs.writeFileString(target, "old");
    const token = yield* choose;
    yield* fs.writeFileString(target, "updated");
    yield* Effect.flip(copy(token));
    expect(yield* fs.readFileString(target)).toBe("updated");
    yield* copy(yield* choose);
    expect(yield* fs.readFileString(target)).toBe("video");
  }),
);

const failures = [
  { reason: "Unknown", code: "ENOSPC", message: "저장할 공간이 부족해요" },
  { reason: "PermissionDenied", code: "EACCES", message: "이 위치에 저장할 수 없어요" },
] as const;

it.live(
  "a partial copy leaves the original intact, removes staging and reports the failure without paths",
  () =>
    Effect.gen(function* () {
      const { choose, copy, app, fs, dir, target, service } = yield* setup();
      yield* Ref.set(app.locale, "ko");
      yield* fs.writeFileString(target, "old");

      for (const { reason, code, message } of failures) {
        const token = yield* choose;

        const broken = FileSystem.make({
          ...fs,
          copyFile: (source, output) =>
            Effect.gen(function* () {
              yield* fs.writeFileString(output, "partial");

              return yield* PlatformError.systemError({
                _tag: reason,
                module: "FileSystem",
                method: "copyFile",
                pathOrDescriptor: source,
                cause: Object.assign(new Error(`cannot save at ${output}`), { code }),
              });
            }),
        });

        const error = yield* copy(token).pipe(
          Effect.provideService(FileSystem.FileSystem, broken),
          Effect.flip,
        );

        expect(error.message).toBe(message);
        expect(yield* fs.readFileString(target)).toBe("old");
        expect((yield* fs.readDirectory(dir)).toSorted()).toEqual(["renamed.mp4", "work"]);
        yield* Effect.flip(service.reveal(1, token));
      }
    }),
);

it.live("neither copy nor reveal accepts another workspace or an escaped source", () =>
  Effect.gen(function* () {
    const { app, service, choose, copy, root, dir, target, fs, revealed, run } = yield* setup();
    const saved = yield* choose;
    yield* copy(saved);
    const pending = yield* choose;
    yield* Ref.set(app.workspace, Option.some(dir));
    yield* Effect.flip(service.reveal(1, saved));
    yield* Effect.flip(service.copy(1, pending, "work/source.mp4"));
    expect(revealed).toEqual([]);
    run(changingWorkspace(Ref.set(app.workspace, Option.some(root))));
    yield* Effect.flip(copy(pending));
    yield* Effect.flip(service.reveal(1, saved));
    yield* fs.writeFileString(path.join(dir, "secret"), "private");
    const error = yield* Effect.flip(service.copy(1, yield* choose, "../secret"));
    expect(error._tag).toBe("NotAWorkspacePath");
    expect(yield* fs.readFileString(target)).toBe("video");
  }),
);

it.live("main-frame navigation, renderer loss and window destruction revoke board grants", () =>
  Effect.gen(function* () {
    const { service, choose, copy, run } = yield* setup();
    const events = new EventEmitter();
    watchDownloadDocument(events, run);
    const token = yield* choose;
    events.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
    events.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    yield* copy(token);
    events.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    yield* Effect.flip(service.reveal(1, token));

    for (const event of ["did-navigate", "render-process-gone", "destroyed"]) {
      const pending = yield* choose;
      events.emit(event);
      yield* Effect.flip(copy(pending));
    }
  }),
);

it.live("a save dialog returned to a retired document grants nothing", () =>
  Effect.gen(function* () {
    const opened = yield* Deferred.make<void>();
    const complete = yield* Deferred.make<void>();
    const dialog = Effect.andThen(Deferred.succeed(opened, undefined), Deferred.await(complete));
    const { service } = yield* setup(dialog);
    const request = yield* Effect.forkChild(service.choose(1, "clip.mp4"));
    yield* Deferred.await(opened);
    yield* service.revoke;
    yield* Deferred.succeed(complete, undefined);
    expect(yield* Fiber.join(request)).toBeNull();
  }),
);

it.live("a revoked copy cannot publish its staged file or recreate a reveal grant", () =>
  Effect.gen(function* () {
    const { service, choose, copy, fs, dir, target } = yield* setup();
    yield* fs.writeFileString(target, "old");
    const token = yield* choose;

    const interrupted = FileSystem.make({
      ...fs,
      copyFile: (source, output) => Effect.andThen(fs.copyFile(source, output), service.revoke),
    });

    yield* copy(token).pipe(Effect.provideService(FileSystem.FileSystem, interrupted), Effect.flip);
    expect(yield* fs.readFileString(target)).toBe("old");
    expect((yield* fs.readDirectory(dir)).toSorted()).toEqual(["renamed.mp4", "work"]);
    yield* Effect.flip(service.reveal(1, token));
  }),
);
