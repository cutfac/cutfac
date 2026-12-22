import { expect } from "bun:test";

import { Deferred, Effect, Fiber, Option, Ref } from "effect";

import { filmToken } from "../src/core/compositionEdits.ts";
import { editDir, variantCodeDir, variantsDir } from "../src/core/editFiles.ts";
import { pickVariant, requestEdit, resolveEdit, restoreBefore } from "../src/core/edits.ts";
import { saveVariant } from "../src/core/editVariants.ts";
import { Conflict, InvalidRequest, WorkspaceError } from "../src/core/errors.ts";
import { updateDetails } from "../src/core/history.ts";
import { ownerOf } from "../src/core/itemRevision.ts";
import { createItem, findFeedback, getItem } from "../src/core/items.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import { ItemDoc } from "../src/core/schema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { McpRun, guardWrite } from "../src/mcp/runGuard.ts";
import { testEffect } from "./effect.ts";
import { itemFiles } from "./itemFiles.ts";
import { boardRun, changeFeedback } from "./mcpGuardSupport.ts";
import { gate, otherProcess } from "./pointerPartSupport.ts";
import { tempWorkspace } from "./support.ts";
import { saveLive, smallFilm } from "./variantMergeSupport.ts";

const it = testEffect(tempWorkspace("File takes"));

const request = Effect.gen(function* () {
  const ws = yield* Workspace;
  const item = yield* createItem({ title: "Compare" });
  const { id, dir } = item;
  const media = `${dir}/clip.mp4`;
  const code = `${dir}/render/main.ts`;
  yield* ws.writeBytes(media, Uint8Array.of(0xff, 1));
  yield* ws.writeText(code, "original");

  const { feedback } = yield* requestEdit(id, {
    body: "Try colors",
    media: "clip.mp4",
    variants: 2,
  });

  const feedbackId = feedback.id;

  const take = Effect.fnUntraced(function* (label: string, byte: number) {
    yield* ws.writeBytes(media, Uint8Array.of(0xfe, byte));
    yield* ws.writeText(code, label);

    return (yield* saveVariant(id, feedbackId, label)).variant;
  });

  const seen = Effect.gen(function* () {
    const current = yield* getItem(id);

    return { owner: ownerOf(current), item: current.revision, film: yield* filmToken(current) };
  });

  const entry = Effect.flatMap(getItem(id), (current) => findFeedback(current, feedbackId));

  return { ws, item, id, feedbackId, media, code, take, seen, entry };
});

it.live("picking and restoring a file take leave later canvas notes in place", () =>
  Effect.gen(function* () {
    const { ws, item, id, feedbackId, take, seen } = yield* request;

    const add = (key: string) =>
      changePlanning(id, {
        kind: "canvas",
        ops: [{ op: "add", item: { kind: "note", id: key, x: 0, y: 0, text: key } }],
      });

    yield* add("A");
    const chosen = yield* take("Red", 2);
    yield* resolveEdit(id, feedbackId, "Ready");
    yield* add("B");
    const notes = Effect.map(readPlanning(item), (book) => book.canvas?.items.map((n) => n.id));
    yield* pickVariant(id, feedbackId, chosen.id, yield* seen, chosen);
    expect(yield* notes).toEqual(["A", "B"]);
    yield* restoreBefore(id, feedbackId, yield* seen);
    expect(yield* notes).toEqual(["A", "B"]);
    expect(yield* ws.exists(`${variantCodeDir(item, feedbackId, chosen.id)}/planning.json`)).toBe(
      false,
    );
  }),
);

it.live("old code snapshots cannot replace the current composition or plan during a decision", () =>
  Effect.gen(function* () {
    const { ws, item, id, feedbackId, take, seen } = yield* request;
    const chosen = yield* take("Red", 2);
    const before = `${editDir(item, feedbackId)}/code`;
    const plan = `${item.dir}/planning.json`;
    yield* changePlanning(id, {
      kind: "canvas",
      ops: [{ op: "add", item: { kind: "note", id: "live", x: 12, y: 30, text: "Keep" } }],
    });
    const planning = yield* ws.digest(plan);
    const src = "audio/score.wav";
    yield* ws.writeBytes(`${item.dir}/${src}`, Uint8Array.of(0xff, 3));
    const film = yield* saveLive(id, { ...smallFilm("current"), music: { src } });

    for (const dir of [before, variantCodeDir(item, feedbackId, chosen.id)]) {
      yield* ws.writeText(`${dir}/planning.json`, "{}");
      yield* ws.writeText(`${dir}/composition.json`, JSON.stringify(smallFilm("old")));
      yield* ws.writeBytes(`${dir}/${src}`, Uint8Array.of(0xff, 4));
    }

    yield* pickVariant(id, feedbackId, chosen.id, yield* seen, chosen);
    expect(yield* filmToken(item)).toBe(film);
    expect(yield* ws.digest(plan)).toBe(planning);
    yield* restoreBefore(id, feedbackId, yield* seen);
    expect(yield* filmToken(item)).toBe(film);
    expect(yield* ws.digest(plan)).toBe(planning);
  }),
);

it.live("a late resolution cannot put back media edited after the user closed a comparison", () =>
  Effect.gen(function* () {
    const { ws, id, feedbackId, media, take, entry } = yield* request;
    yield* take("Red", 2);
    yield* resolveEdit(id, feedbackId, "Fine as it is");
    yield* ws.writeBytes(media, Uint8Array.of(0xfd, 3, 4));
    const later = yield* ws.digest(media);
    yield* resolveEdit(id, feedbackId, "Agent finished");
    expect(yield* ws.digest(media)).toBe(later);
    expect((yield* entry).resolution).toBe("Fine as it is");
  }),
);

it.live("Done waits for a take switch to restore its code before pruning alternatives", () =>
  Effect.gen(function* () {
    const { ws, id, item, feedbackId, media, code, take, seen, entry } = yield* request;
    const a = yield* take("A", 2);
    const b = yield* take("B", 3);
    const expected = yield* ws.digest(`${item.dir}/${b.file}`);
    yield* pickVariant(id, feedbackId, a.id, yield* seen, a);

    const copied = yield* gate();

    const switching = yield* Effect.forkChild(
      pickVariant(id, feedbackId, b.id, yield* seen, b).pipe(
        Effect.provideService(Workspace, {
          ...ws,
          copy: (from, to) =>
            Effect.andThen(ws.copy(from, to), to === media ? copied.hold : Effect.void),
        }),
      ),
    );

    yield* copied.reached;
    const busy = yield* Deferred.make<void>();

    const done = yield* Effect.forkChild(
      updateDetails(id, { status: "done" }).pipe(
        Effect.provideService(Workspace, otherProcess(ws, Deferred.succeed(busy, undefined))),
      ),
    );

    yield* Effect.raceFirst(Deferred.await(busy), Fiber.await(done));
    const available = yield* ws.exists(`${item.dir}/${b.file}`);
    yield* copied.release;
    yield* Fiber.join(switching);
    yield* Fiber.join(done);

    expect((yield* entry).variants).toMatchObject({ picked: "B", saved: [] });
    expect(yield* ws.digest(media)).toBe(expected);
    expect(yield* ws.readText(code)).toBe("B");
    expect(available).toBeTrue();
    expect(yield* ws.exists(variantsDir(item, feedbackId))).toBeFalse();
  }),
);

it.live("Done cannot prune a replacement item or report a retryable stale after saving", () =>
  Effect.gen(function* () {
    const { ws, id, item, feedbackId, take, seen } = yield* request;
    const chosen = yield* take("A", 2);
    yield* pickVariant(id, feedbackId, chosen.id, yield* seen, chosen);
    const saved = yield* gate();

    const done = yield* Effect.forkChild(
      updateDetails(id, { status: "done" }, yield* seen).pipe(
        Effect.provideService(Workspace, {
          ...ws,
          writeYaml: (path, schema, value) =>
            Effect.andThen(
              ws.writeYaml(path, schema, value),
              path === `${item.dir}/history/history.yaml` ? saved.hold : Effect.void,
            ),
        }),
        Effect.result,
      ),
    );

    yield* saved.reached;
    const { doc } = yield* getItem(id);
    expect(doc.status).toBe("done");
    yield* ws.writeYaml(`${item.dir}/item.yaml`, ItemDoc, {
      ...doc,
      created: "2031-01-01T00:00:00.000Z",
    });
    const before = yield* itemFiles(id);
    yield* saved.release;
    const result = yield* Fiber.join(done);

    expect(yield* itemFiles(id)).toEqual(before);
    expect(yield* Effect.flip(Effect.fromResult(result))).toBeInstanceOf(Conflict);
  }),
);

it.live("stopping a board run during the take copy refuses the save and discards its files", () =>
  Effect.gen(function* () {
    const { ws, id, item, feedbackId, media, entry } = yield* request;
    const run = "working";
    yield* changeFeedback(id, feedbackId, (f) => ({ ...f, run: boardRun(run) }));

    const guard = guardWrite(id, feedbackId).pipe(
      Effect.provideService(McpRun, { token: Option.some({ item: id, request: feedbackId, run }) }),
    );

    const copied = yield* gate();

    const saving = yield* Effect.forkChild(
      saveVariant(id, feedbackId, "Red", undefined, undefined, guard).pipe(
        Effect.provideService(Workspace, {
          ...ws,
          copy: (from, to) =>
            Effect.andThen(ws.copy(from, to), from === media ? copied.hold : Effect.void),
        }),
        Effect.result,
      ),
    );

    yield* copied.reached;
    yield* changeFeedback(id, feedbackId, (f) => ({ ...f, run: boardRun(run, "stopped") }));
    yield* copied.release;
    const result = yield* Fiber.join(saving);

    expect((yield* entry).variants?.saved).toEqual([]);
    expect(yield* ws.list(variantsDir(item, feedbackId))).toEqual([]);
    expect(yield* Effect.flip(Effect.fromResult(result))).toBeInstanceOf(Conflict);
  }),
);

it.live("a closed comparison cannot accept another take even before a decision", () =>
  Effect.gen(function* () {
    const { id, feedbackId, take, entry } = yield* request;
    const first = yield* take("Red", 2);
    yield* resolveEdit(id, feedbackId, "Fine as it is");
    const error = yield* Effect.flip(saveVariant(id, feedbackId, "Blue"));
    expect(error).toBeInstanceOf(InvalidRequest);
    expect((yield* entry).variants?.saved.map((v) => v.id)).toEqual([first.id]);
  }),
);

it.live("a post-commit reread failure leaves the recorded take and its code intact", () =>
  Effect.gen(function* () {
    const { ws, id, item, feedbackId, media, code, entry } = yield* request;
    const file = `${item.dir}/item.yaml`;
    const saved = yield* Ref.make(false);

    const error = yield* Effect.flip(
      saveVariant(id, feedbackId, "Red").pipe(
        Effect.provideService(Workspace, {
          ...ws,
          writeYaml: (path, schema, value) =>
            Effect.andThen(
              ws.writeYaml(path, schema, value),
              path === file ? Ref.set(saved, true) : Effect.void,
            ),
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
    const stored = (yield* entry).variants!.saved[0]!;
    expect(stored.label).toBe("Red");
    expect(yield* ws.digest(`${item.dir}/${stored.file}`)).toBe(yield* ws.digest(media));
    expect(yield* ws.digest(`${variantCodeDir(item, feedbackId, stored.id)}/render/main.ts`)).toBe(
      yield* ws.digest(code),
    );
  }),
);
