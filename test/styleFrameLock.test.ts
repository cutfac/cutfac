// @effect-diagnostics strictEffectProvide:off
import { describe, expect, test } from "bun:test";

import { Deferred, Effect, FileSystem, Fiber, Layer, Option, Predicate, Queue } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { defineVideo } from "../src/core/composition.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { requestEdit, resolveEdit, resolveEditWithCanvas } from "../src/core/edits.ts";
import { Conflict } from "../src/core/errors.ts";
import { fileKey } from "../src/core/fileName.ts";
import { createItem, getItem, type Item } from "../src/core/items.ts";
import { changePlanning, finishPlanning, readPlanning } from "../src/core/planningStore.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { film } from "./mcpGuardSupport.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("style frame lock"), fakeAgents));

const live: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

const shot = { seconds: 2, sketch: "", visual: "Pier", purpose: "Opening", line: "" };

const paint = Effect.fnUntraced(function* (file: string, color: string) {
  const ws = yield* Workspace;

  yield* runChecked("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `color=c=${color}:s=90x60`,
    "-frames:v",
    "1",
    "-update",
    "1",
    yield* ws.abs(file),
  ]);
});

const paintedRequest = Effect.fnUntraced(function* (colors: readonly string[] = ["red"]) {
  const ws = yield* Workspace;
  const item = yield* createItem({ title: "Harbor" });
  const { feedback } = yield* requestEdit(item.id, { body: "Sketch", creative: { kind: "board" } });

  yield* resolveEdit(item.id, feedback.id, "Ready", undefined, {
    concepts: [{ title: "Harbor", why: "Quiet", shots: [shot, { ...shot, visual: "Boat" }] }],
  });

  const version = (yield* readPlanning(item)).versions[0]!;

  if (version.value.kind !== "board") throw new Error("Expected a board");

  const requested = yield* requestEdit(item.id, {
    body: "Paint the boat",
    storyboard: {
      parent: feedback.id,
      base: version.id,
      selected: [2],
      styleFrames: true,
      plan: version.value.plan,
    },
  });

  const folder = "artwork/" + fileKey(requested.feedback.id);
  const srcs = colors.map((color) => `${folder}/${color}.png`);

  yield* ws.mkdir(item.dir + "/" + folder);
  yield* Effect.forEach(colors, (color, index) => paint(`${item.dir}/${srcs[index]}`, color));

  const frame = {
    number: 2,
    width: 180,
    height: 320,
    background: "#162031",
    layers: srcs.map((src, index) => ({
      id: `layer-${index}`,
      src,
      x: 45 + (index % 2) * 90,
      y: 40 + Math.floor(index / 2) * 80,
      width: 90,
      height: 60,
    })),
  };

  return {
    item,
    feedbackId: requested.feedback.id,
    srcs,
    working: (index: number) => `${item.dir}/${srcs[index]}`,
    frame,
  };
});

const assetsOf = Effect.fnUntraced(function* (item: Item) {
  const ws = yield* Workspace;
  const fs = yield* FileSystem.FileSystem;

  return yield* fs
    .readDirectory(yield* ws.abs(`${item.dir}/history/compositions/assets`))
    .pipe(Effect.orElseSucceed(() => []));
});

const swappingOnSecondCall = (file: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const calls = { count: 0 };

    const guard = Effect.gen(function* () {
      calls.count += 1;

      if (calls.count === 2)
        yield* paint(file, "white").pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.orDie,
        );
    });

    return { calls, guard };
  });

/** Run `work` with each ffprobe it starts held until `action` has finished while it waits. */
const actWhileProbing = <A, E, R, E2, R2>(
  work: Effect.Effect<A, E, R>,
  action: (probe: number) => Effect.Effect<unknown, E2, R2>,
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const started = yield* Queue.unbounded<Deferred.Deferred<void>>();

    const blocking = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        if (Predicate.isTagged(command, "StandardCommand") && command.command === "ffprobe") {
          const release = yield* Deferred.make<void>();

          yield* Queue.offer(started, release);
          yield* Deferred.await(release);
        }

        return yield* spawner.spawn(command);
      }),
    );

    const running = yield* work.pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, blocking),
      Effect.forkChild({ startImmediately: true }),
    );

    let probes = 0;

    for (;;) {
      const probe = yield* Effect.raceFirst(
        Queue.take(started).pipe(Effect.asSome),
        Fiber.await(running).pipe(Effect.as(Option.none())),
      );

      if (Option.isNone(probe)) break;

      yield* action(probes).pipe(Effect.timeout("5 seconds"));
      probes += 1;
      yield* Deferred.succeed(probe.value, undefined);
    }

    return { result: yield* Fiber.join(running), probes };
  });

const addNote = (item: Item, probe: number) =>
  changePlanning(item.id, {
    kind: "canvas",
    ops: [
      {
        op: "add",
        item: { id: `note-${probe}`, kind: "note", x: -400, y: probe * 200, text: "Waiting" },
      },
    ],
  });

const notesOf = Effect.fnUntraced(function* (item: Item) {
  const book = yield* readPlanning(item);

  return (book.canvas?.items ?? []).flatMap((entry) => (entry.kind === "note" ? [entry.id] : []));
});

describe("style frame probes and the item locks", () => {
  live(
    "a direct save goes through while every style frame probe is pending",
    () =>
      Effect.gen(function* () {
        const { item, feedbackId, frame } = yield* paintedRequest();
        let revision = yield* saveFilm(item, defineVideo({ ...film, version: 1 }), undefined);

        const { result: resolved, probes } = yield* actWhileProbing(
          resolveEdit(item.id, feedbackId, "Warm paint", undefined, { frames: [frame] }),
          (probe) =>
            Effect.gen(function* () {
              const next = defineVideo({
                ...film,
                version: 1,
                scenes: [
                  { ...film.scenes[0]!, background: probe % 2 === 0 ? "#334455" : "#221122" },
                ],
              });

              revision = yield* saveFilm(yield* getItem(item.id), next, revision, {
                cause: "edit",
              });
            }),
        );

        expect(probes).toBe(1);
        expect(resolved.doc.feedback.find((entry) => entry.id === feedbackId)?.status).toBe(
          "resolved",
        );
        expect((yield* readPlanning(item)).versions.at(-1)?.feedbackId).toBe(feedbackId);
        expect(Option.getOrThrow(yield* liveComposition(yield* getItem(item.id))).revision).toBe(
          revision,
        );
      }),
    30_000,
  );

  live(
    "a board canvas edit goes through while resolve_feedback probes a style frame",
    () =>
      Effect.gen(function* () {
        const { item, feedbackId, frame } = yield* paintedRequest();

        const { result: resolved, probes } = yield* actWhileProbing(
          resolveEdit(item.id, feedbackId, "Warm paint", undefined, { frames: [frame] }),
          (probe) => addNote(item, probe),
        );

        expect(probes).toBe(1);
        expect(resolved.doc.feedback.find((entry) => entry.id === feedbackId)?.status).toBe(
          "resolved",
        );
        expect((yield* readPlanning(item)).versions.at(-1)?.feedbackId).toBe(feedbackId);
        expect(yield* notesOf(item)).toEqual(["note-0"]);
      }),
    30_000,
  );

  live(
    "a board canvas edit goes through while an agent run's planning result is probed",
    () =>
      Effect.gen(function* () {
        const { item, feedbackId, frame } = yield* paintedRequest();

        const { result: found, probes } = yield* actWhileProbing(
          finishPlanning(item.id, feedbackId, "Warm paint", { frames: [frame] }),
          (probe) => addNote(item, probe),
        );

        expect(probes).toBe(1);
        expect(found).toBe(true);
        expect((yield* readPlanning(item)).versions.at(-1)?.feedbackId).toBe(feedbackId);
        expect(yield* notesOf(item)).toEqual(["note-0"]);
      }),
    30_000,
  );

  live(
    "one of several images changed after validation leaves none of them pinned",
    () =>
      Effect.gen(function* () {
        const { item, feedbackId, srcs, working, frame } = yield* paintedRequest([
          "red",
          "green",
          "blue",
          "yellow",
        ]);

        const swap = yield* swappingOnSecondCall(working(3));

        const failure = yield* Effect.flip(
          resolveEditWithCanvas(
            item.id,
            feedbackId,
            "Warm paint",
            undefined,
            { frames: [frame] },
            undefined,
            swap.guard,
          ),
        );

        expect(swap.calls.count).toBe(2);
        expect(failure).toBeInstanceOf(Conflict);
        expect(failure.message).toBe(`${srcs[3]} changed. Read the film and try again.`);
        expect(yield* assetsOf(item)).toEqual([]);
        expect((yield* readPlanning(item)).versions).toHaveLength(1);
        expect(
          (yield* getItem(item.id)).doc.feedback.find((entry) => entry.id === feedbackId)?.status,
        ).toBe("open");
      }),
    30_000,
  );
});
