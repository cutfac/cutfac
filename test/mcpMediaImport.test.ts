import { expect } from "bun:test";

import { Effect, FileSystem, Layer, Option, Path, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";

import { Conflict, InvalidRequest, StaleRevision } from "../src/core/errors.ts";
import { addFeedback, createItem, getItem } from "../src/core/items.ts";
import { importLocalMedia } from "../src/core/localMediaImport.ts";
import type { RunToken } from "../src/core/runOwnership.ts";
import { Workspace } from "../src/core/workspace.ts";
import { MediaImportToolkit, mediaImportHandlers } from "../src/mcp/mediaImport.ts";
import { McpRun } from "../src/mcp/runGuard.ts";
import { testEffect } from "./effect.ts";
import { ENDED, boardRun, changeFeedback } from "./mcpGuardSupport.ts";
import { tempWorkspace } from "./support.ts";

const services = Layer.merge(tempWorkspace("local import"), FetchHttpClient.layer);

const Imported = Schema.Struct({
  id: Schema.String,
  target: Schema.Literals(["media", "references"]),
  path: Schema.String,
  revisions: Schema.Struct({ item: Schema.String }),
});

const it = testEffect(services);

const toolkit = Effect.fnUntraced(function* (token = Option.none<RunToken>()) {
  const context = yield* Layer.build(mediaImportHandlers.pipe(Layer.provide(McpRun.layer(token))));

  return yield* Effect.provideContext(MediaImportToolkit, context);
});

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const ws = yield* Workspace;
  const dir = yield* fs.makeTempDirectoryScoped();
  const source = path.join(dir, "Logo Final!.PNG");

  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );

  yield* fs.writeFile(source, bytes);
  const item = yield* createItem({ title: "Local import" });
  const handlers = yield* toolkit();

  const call = (params: Parameters<typeof handlers.handle>[1]) =>
    handlers.handle("import_local_media", params).pipe(
      Effect.flatMap(Stream.runLast),
      Effect.flatMap((output) =>
        Effect.orDie(Schema.decodeUnknownEffect(Imported)(Option.getOrThrow(output).result)),
      ),
    );

  return { fs, path, ws, dir, source, bytes, item, id: item.id, call };
});

it.live("imports a long Korean image name twice without overwriting either copy", () =>
  Effect.gen(function* () {
    const { fs, ws, bytes, source, item, id, call } = yield* fixture;
    const name = `Logo! ${"한".repeat(100)}.PNG`;
    const first = yield* call({ id, source, name });
    const second = yield* call({ id, source, name });
    expect(first.path).toMatch(/^(?:\[1x1\] )?logo-한+\.png$/);
    expect(Buffer.byteLength(first.path)).toBeLessThanOrEqual(160);
    expect(second.path).toBe(first.path.replace(".png", "-2.png"));
    expect(second).toMatchObject({
      id,
      target: "media",
      revisions: { item: (yield* getItem(id)).revision },
    });

    for (const result of [first, second]) {
      const file = yield* ws.abs(`${item.dir}/${result.path}`);
      expect(Buffer.from(yield* fs.readFile(file))).toEqual(bytes);
    }
  }),
);

it.live("publishes nested references under safe folder and file names", () =>
  Effect.gen(function* () {
    const { id, source, item, call, ws, fs, bytes } = yield* fixture;

    const result = yield* call({
      id,
      source,
      target: "references",
      name: "Brand!/Logo Final!.png",
    });

    expect(result).toEqual({
      id,
      target: "references",
      path: "references/brand",
      revisions: { item: item.revision },
    });
    const file = yield* ws.abs(`${item.dir}/references/brand/logo-final.png`);
    expect(Buffer.from(yield* fs.readFile(file))).toEqual(bytes);
  }),
);

if (process.platform === "darwin") {
  it.live("imports a regular macOS file named in a different Hangul normalization", () =>
    Effect.gen(function* () {
      const { id, item, call, fs, path, dir, ws } = yield* fixture;
      const source = path.join(dir, "영상.txt");
      yield* fs.writeFileString(source, "Original");
      const result = yield* call({ id, source: source.normalize("NFD"), target: "references" });
      expect(yield* ws.readText(`${item.dir}/${result.path}`)).toBe("Original");
    }),
  );
}

it.live("accepts text as a reference but not as media", () =>
  Effect.gen(function* () {
    const { id, item, call, ws, fs, dir, path } = yield* fixture;
    const source = path.join(dir, "Script.txt");
    yield* fs.writeFileString(source, "Intro");
    const failure = yield* Effect.flip(call({ id, source }));
    expect(failure).toBeInstanceOf(InvalidRequest);
    expect(failure.message).toContain("Not a video or image");
    const result = yield* call({ id, source, target: "references" });
    expect(result.path).toBe("references/script.txt");
    expect(yield* ws.readText(`${item.dir}/${result.path}`)).toBe("Intro");
  }),
);

it.live(
  "refuses symlinks, special files, directories, missing or relative paths and oversized files",
  () =>
    Effect.gen(function* () {
      const { id, item, source, dir, path, fs, call, ws } = yield* fixture;
      const link = path.join(dir, "alias.png");
      const linkedFolder = path.join(dir, "alias");
      yield* fs.symlink(source, link);
      yield* fs.symlink(dir, linkedFolder);
      const before = yield* ws.list(item.dir);

      for (const [file, reason] of [
        [link, "Symlinks"],
        ["/dev/null", "regular file"],
        [path.join(linkedFolder, path.basename(source)), "Symlinks"],
        [dir, "regular file"],
        [path.join(dir, "missing.png"), "does not exist"],
        ["relative.png", "absolute path"],
        [`${source}\0`, "absolute path"],
      ] as const) {
        const failure = yield* Effect.flip(call({ id, source: file, target: "references" }));
        expect(failure).toBeInstanceOf(InvalidRequest);
        expect(failure.message).toContain(reason);
      }

      const oversized = yield* Effect.flip(importLocalMedia(id, { source, maxBytes: 10 }));
      expect(oversized).toBeInstanceOf(InvalidRequest);
      expect(oversized.message).toContain("10 bytes");
      expect(yield* ws.list(item.dir)).toEqual(before);
    }),
);

it.live("replacing the source with a symlink during staging cannot redirect the copy", () =>
  Effect.gen(function* () {
    const { id, item, source, dir, path, fs, ws, bytes } = yield* fixture;
    const replacement = path.join(dir, "replacement.txt");
    yield* fs.writeFileString(replacement, "Not the requested file");

    const result = yield* importLocalMedia(id, { source, target: "references" }).pipe(
      Effect.provideService(Workspace, {
        ...ws,
        importFile: (from, to) =>
          fs
            .remove(source)
            .pipe(
              Effect.andThen(fs.symlink(replacement, source)),
              Effect.orDie,
              Effect.andThen(ws.importFile(from, to)),
            ),
      }),
    );

    const file = yield* ws.abs(`${item.dir}/${result.path}`);
    expect(Buffer.from(yield* fs.readFile(file))).toEqual(bytes);
  }),
);

it.live("rejects a source that grows past the byte limit during staging", () =>
  Effect.gen(function* () {
    const { id, source, fs, ws, bytes } = yield* fixture;

    const failure = yield* importLocalMedia(id, { source, maxBytes: bytes.length }).pipe(
      Effect.provideService(Workspace, {
        ...ws,
        importFile: (from, to) =>
          Effect.gen(function* () {
            yield* fs.writeFileString(source, "more", { flag: "a" }).pipe(Effect.orDie);
            yield* ws.importFile(from, to);
            expect((yield* ws.stat(to)).size).toBeLessThanOrEqual(bytes.length);
          }),
      }),
      Effect.flip,
    );

    expect(failure).toBeInstanceOf(InvalidRequest);
    expect(failure.message).toContain(`${bytes.length} bytes`);
    expect((yield* getItem(id)).media).toEqual([]);
  }),
);

it.live("rejects traversal, hidden destinations, nested media and invalid item IDs", () =>
  Effect.gen(function* () {
    const { id, source, call, fs, path, dir } = yield* fixture;

    for (const name of [
      "../escape.png",
      "/etc/passwd",
      "a/../../escape.png",
      ".env",
      ".git/config",
      "a\\b.png",
      "a//b.png",
      "a/./b.png",
      "a/ .. /b.txt",
      "a/ . /b.txt",
      "a/   /b.txt",
      "a/ .hidden /b.txt",
      "  ",
      "a\0b",
    ]) {
      expect(yield* Effect.flip(call({ id, source, target: "references", name }))).toBeInstanceOf(
        InvalidRequest,
      );
    }

    const hidden = path.join(dir, ".hidden.png");
    yield* fs.writeFileString(hidden, "hidden");
    expect(yield* Effect.flip(call({ id, source: hidden }))).toBeInstanceOf(InvalidRequest);
    expect(yield* Effect.flip(call({ id, source, name: "sub/file.png" }))).toBeInstanceOf(
      InvalidRequest,
    );
    expect(yield* Effect.flip(call({ id: `../${id}`, source }))).toBeInstanceOf(InvalidRequest);
  }),
);

it.live("a rejected import never exposes an empty media file during the run check", () =>
  Effect.gen(function* () {
    const { id, source, ws, item } = yield* fixture;
    const stopped = new Conflict({ message: ENDED });

    const before = Effect.gen(function* () {
      const entries = yield* ws.list(item.dir);
      expect(entries.filter(({ name }) => name.endsWith(".png"))).toEqual([]);

      return yield* stopped;
    });

    expect(yield* Effect.flip(importLocalMedia(id, { source, before }))).toBe(stopped);
  }),
);

for (const target of ["media", "references"] as const) {
  it.live(`a run stopped during staging leaves no ${target} behind`, () =>
    Effect.gen(function* () {
      const { id, source, ws, item, fs } = yield* fixture;
      const caller = yield* createItem({ title: "Agent" });
      const { feedback } = yield* addFeedback(caller.id, { body: "Add a logo" });
      const token = { item: caller.id, request: feedback.id, run: "import" };

      const setRun = (status: "running" | "stopped") =>
        changeFeedback(caller.id, feedback.id, (entry) => ({
          ...entry,
          run: boardRun(token.run, status),
        }));

      yield* setRun("running");

      const handlers = yield* toolkit(Option.some(token)).pipe(
        Effect.provideService(Workspace, {
          ...ws,
          importFile: (from, to) =>
            ws
              .importFile(from, to)
              .pipe(
                Effect.tap(
                  setRun("stopped").pipe(Effect.provideService(Workspace, ws), Effect.orDie),
                ),
              ),
        }),
      );

      const failure = yield* handlers
        .handle("import_local_media", { id, source, target })
        .pipe(Effect.flatMap(Stream.runDrain), Effect.flip);

      expect(failure).toBeInstanceOf(Conflict);
      expect(failure.message).toBe(ENDED);
      const dir = target === "media" ? item.dir : `${item.dir}/references`;
      expect(yield* fs.readDirectory(yield* ws.abs(dir))).toEqual(
        target === "media" ? ["item.yaml"] : [],
      );
    }),
  );
}

it.live("stale owners and stopped board runs cannot publish imports", () =>
  Effect.gen(function* () {
    const { id, source, call, ws, item } = yield* fixture;
    const { feedback } = yield* addFeedback(id, { body: "Add a logo" });
    yield* changeFeedback(id, feedback.id, (entry) => ({
      ...entry,
      run: boardRun("old", "stopped"),
    }));
    const before = yield* ws.list(item.dir);

    for (const target of ["media", "references"] as const) {
      const stale = yield* Effect.flip(call({ id, source, target, ifMatch: { owner: "stale" } }));
      expect(stale).toBeInstanceOf(StaleRevision);
      expect(stale).toMatchObject({ part: "owner" });
    }

    const stopped = yield* toolkit(Option.some({ item: id, request: feedback.id, run: "old" }));

    const failure = yield* Effect.flip(
      stopped.handle("import_local_media", { id, source }).pipe(Effect.flatMap(Stream.runDrain)),
    );

    expect(failure).toBeInstanceOf(Conflict);
    expect(failure.message).toContain("run has ended");
    expect(yield* ws.list(item.dir)).toEqual(before);
  }),
);
