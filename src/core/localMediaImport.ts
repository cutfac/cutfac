// Effect's noFollow covers only the leaf and can't open a FIFO nonblocking.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import { constants, type FileHandle, open } from "node:fs/promises";

import { Effect, Option, Path, PlatformError, Schema, Stream } from "effect";

import { InvalidRequest } from "./errors.ts";
import { slugify } from "./fileName.ts";
import type { IfMatch } from "./itemRevision.ts";
import { extension, mediaKind } from "./media.ts";
import { importMedia } from "./mediaImport.ts";
import { addItemReferences, type ReferenceCheck } from "./references.ts";

export const MAX_LOCAL_IMPORT_BYTES = 8 * 1024 ** 3;

export const LocalImportTarget = Schema.Literals(["media", "references"]);

export interface LocalImportOptions {
  readonly source: string;
  readonly target?: "media" | "references" | undefined;
  readonly name?: string | undefined;
  readonly ifMatch?: IfMatch | undefined;
  readonly maxBytes?: number | undefined;
  readonly before?: ReferenceCheck | undefined;
}

const invalid = (message: string) => new InvalidRequest({ message });

const linked = Schema.is(Schema.Struct({ code: Schema.Literals(["ELOOP", "ENOTDIR"]) }));

// Darwin's <sys/fcntl.h> defines this instead of combining it with O_NOFOLLOW.
const O_NOFOLLOW_ANY = 0x20000000;

const openSource = Effect.fnUntraced(function* (source: string) {
  const acquire = (name: string, flags: number) =>
    Effect.acquireRelease(
      Effect.tryPromise({
        try: () => open(name, flags | constants.O_RDONLY | constants.O_NONBLOCK),
        catch: (error) =>
          linked(error)
            ? invalid("Symlinks and non-directory parents cannot be imported.")
            : invalid(`Source file does not exist or cannot be read: ${source}`),
      }),
      (file) => Effect.promise(() => file.close()),
    );

  if (process.platform === "darwin") {
    // Resolve only the fixed system aliases (including the default TMPDIR), not user links.
    return yield* acquire(source.replace(/^\/(var|tmp)\//i, "/private/$1/"), O_NOFOLLOW_ANY);
  }

  if (process.platform === "linux") {
    // Anchor each lookup to the opened directory, so a renamed ancestor cannot redirect it.
    const parts = source.split("/").slice(1);

    const parent = yield* Effect.reduce(
      parts.slice(0, -1),
      () => "",
      (dir, part) =>
        acquire(`${dir}/${part}`, constants.O_DIRECTORY | constants.O_NOFOLLOW).pipe(
          Effect.map((folder) => `/proc/self/fd/${folder.fd}`),
        ),
    );

    return yield* acquire(`${parent}/${parts.at(-1)}`, constants.O_NOFOLLOW);
  }

  return yield* invalid("This system cannot safely open a local file without following symlinks.");
});

const contents = (file: FileHandle, size: number) => {
  const failed = (reason: PlatformError.SystemErrorTag, cause?: unknown) =>
    PlatformError.systemError({
      _tag: reason,
      module: "FileSystem",
      method: "read",
      pathOrDescriptor: file.fd,
      cause,
    });

  return Stream.unfold(0, (offset) =>
    Effect.gen(function* () {
      if (offset === size) return undefined;
      const bytes = new Uint8Array(Math.min(size - offset, 1024 * 1024));

      const { bytesRead } = yield* Effect.tryPromise({
        try: () => file.read(bytes, 0, bytes.length, offset),
        catch: (cause) => failed("Unknown", cause),
      });

      if (bytesRead === 0) return yield* failed("UnexpectedEof");

      return [bytes.subarray(0, bytesRead), offset + bytesRead] as const;
    }),
  );
};

const localFile = Effect.fnUntraced(function* (input: string, limit: number) {
  const path = yield* Path.Path;

  if (input.trim() === "" || input.includes("\0") || !path.isAbsolute(input))
    return yield* invalid("Provide an absolute path to an existing local file.");

  const source = path.resolve(input);
  const file = yield* openSource(source);

  const checkedSize = Effect.gen(function* () {
    const stat = yield* Effect.tryPromise({
      try: () => file.stat(),
      catch: () => invalid(`Cannot inspect source file: ${source}`),
    });

    if (!stat.isFile()) return yield* invalid("Source path must be a regular file.");

    if (!(stat.size <= limit))
      return yield* invalid(`Source file exceeds the import limit of ${limit} bytes.`);

    return stat.size;
  });

  const size = yield* checkedSize;

  const check = Effect.gen(function* () {
    if ((yield* checkedSize) !== size) return yield* invalid("Source size changed during import.");
  });

  return { name: path.basename(source), bytes: contents(file, size), check };
});

function referenceName(leaf: string) {
  const dot = leaf.lastIndexOf(".");
  const ext = leaf.slice(dot + 1);

  return dot > 0 && /^[a-z0-9]{1,16}$/i.test(ext)
    ? `${slugify(leaf.slice(0, dot))}.${ext.toLowerCase()}`
    : slugify(leaf);
}

export const importLocalMedia = Effect.fn("localMediaImport.importLocalMedia")(function* (
  id: string,
  options: LocalImportOptions,
) {
  const limit = Math.min(options.maxBytes ?? MAX_LOCAL_IMPORT_BYTES, MAX_LOCAL_IMPORT_BYTES);
  const file = yield* localFile(options.source, limit);
  const before = Effect.andThen(file.check, options.before ?? Effect.void);
  const target = options.target ?? "media";
  const rawName = options.name?.trim() ?? file.name;
  const parts = rawName.split("/").map((part) => part.trim());

  if (
    rawName.includes("\0") ||
    rawName.includes("\\") ||
    /^[a-z]:\//i.test(rawName) ||
    parts.some((part) => part === "" || part === "." || part === "..")
  )
    return yield* invalid(
      "Invalid destination name: path traversal and absolute paths are not allowed.",
    );

  if (parts.some((part) => part.startsWith(".")))
    return yield* invalid("Hidden file or folder names are not allowed.");

  if (target === "media") {
    if (parts.length > 1) return yield* invalid("Media destination name cannot contain folders.");

    if (Option.isNone(mediaKind(rawName)))
      return yield* invalid(`Not a video or image file: ${rawName}`);

    const ext = extension(rawName);
    const stem = rawName.slice(0, rawName.length - ext.length - 1);

    const imported = yield* importMedia(
      id,
      file.bytes,
      `${slugify(stem)}.${ext}`,
      options.ifMatch,
      before,
    );

    return {
      id: imported.item.id,
      target: "media" as const,
      path: imported.name,
      revisions: { item: imported.item.revision },
    };
  }

  const safeRelPath = parts
    .map((part, index) => (index === parts.length - 1 ? referenceName(part) : slugify(part)))
    .join("/");

  const { item, added } = yield* addItemReferences(
    id,
    [{ source: file.bytes, path: safeRelPath }],
    options.ifMatch,
    before,
  );

  if (added[0] === undefined) return yield* invalid("No reference was imported.");

  return {
    id: item.id,
    target: "references" as const,
    path: added[0],
    revisions: { item: item.revision },
  };
}, Effect.scoped);
