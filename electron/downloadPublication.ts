import { Effect, FileSystem, Option, Path, Predicate, Ref, Schema, Stream } from "effect";
import type { PlatformError } from "effect/PlatformError";

import { newUuid } from "../src/core/crypto.ts";
import type { Messages } from "./messages.ts";

class DownloadFailed extends Schema.TaggedError<DownloadFailed>()("DownloadFailed", {
  message: Schema.String,
}) {}

export const failed = (message: string) => new DownloadFailed({ message });

const outOfSpace = Schema.is(Schema.Struct({ code: Schema.Literals(["ENOSPC", "EDQUOT"]) }));

export const saveError = (text: Messages) => (error: PlatformError) => {
  if (outOfSpace(error.cause)) return failed(text.saveNoSpace);

  if (Predicate.isTagged(error.reason, "AlreadyExists")) return failed(text.saveExists);

  return failed(text.saveFailed);
};

export const inspect = Effect.fn("Downloads.inspect")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;

  return yield* fs.stat(file).pipe(
    Effect.asSome,
    Effect.catchIf(
      (error) => Predicate.isTagged(error.reason, "NotFound"),
      () => Effect.succeedNone,
    ),
  );
});

const unchanged = (before: FileSystem.File.Info, now: FileSystem.File.Info) =>
  before.type === "File" &&
  now.type === "File" &&
  before.dev === now.dev &&
  Option.getOrNull(before.ino) === Option.getOrNull(now.ino) &&
  before.size === now.size &&
  Option.getOrNull(before.mtime)?.getTime() === Option.getOrNull(now.mtime)?.getTime() &&
  Option.getOrNull(before.birthtime)?.getTime() === Option.getOrNull(now.birthtime)?.getTime();

type CheckGrant = Effect.Effect<void, DownloadFailed>;

const copyExclusive = Effect.fn("Downloads.copyExclusive")(function* (
  source: string,
  destination: string,
  checkGrant: CheckGrant,
) {
  const fs = yield* FileSystem.FileSystem;
  const owner = yield* Ref.make(Option.none<{ dev: number; ino: number }>());

  const removePartial = Effect.gen(function* () {
    const created = yield* Ref.get(owner);

    if (Option.isNone(created)) return;

    const current = yield* fs.stat(destination);

    if (current.dev === created.value.dev && Option.contains(current.ino, created.value.ino))
      yield* fs.remove(destination);
  });

  yield* checkGrant;

  yield* Effect.gen(function* () {
    const output = yield* fs.open(destination, { flag: "wx" });
    const { dev, ino } = yield* output.stat;

    if (Number.isFinite(dev) && Option.isSome(ino) && ino.value > 0)
      yield* Ref.set(owner, Option.some({ dev, ino: ino.value }));

    yield* fs
      .stream(source, { chunkSize: 1024 * 1024 })
      .pipe(Stream.runForEach((chunk) => Effect.andThen(checkGrant, output.writeAll(chunk))));
    yield* checkGrant;
    yield* output.sync;
    yield* checkGrant;
  }).pipe(
    Effect.scoped,
    Effect.onError(() => Effect.ignore(removePartial)),
  );
});

export const publish = Effect.fn("Downloads.publish")(function* (
  source: string,
  destination: string,
  previous: Option.Option<FileSystem.File.Info>,
  checkGrant: CheckGrant,
  text: Messages,
) {
  if (Option.isNone(previous)) return yield* copyExclusive(source, destination, checkGrant);

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const temp = path.join(path.dirname(destination), `.${yield* newUuid}.tmp`);

  yield* Effect.gen(function* () {
    yield* fs.copyFile(source, temp);

    const now = yield* inspect(destination);

    if (Option.isNone(now) || !unchanged(previous.value, now.value))
      return yield* failed(text.saveChanged);

    yield* checkGrant;
    yield* fs.rename(temp, destination);
  }).pipe(Effect.ensuring(Effect.ignore(fs.remove(temp, { force: true }))));
});
