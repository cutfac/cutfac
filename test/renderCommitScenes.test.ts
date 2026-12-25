import { expect, test } from "bun:test";

import { Deferred, Effect, Fiber, Option, Predicate } from "effect";

import { WorkspaceError } from "../src/core/errors.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { makeRenders, readRender } from "../src/core/render.ts";
import { activeBatch, readSequence, sameFile } from "../src/core/scenes.ts";
import { Workspace, type WorkspaceService } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const live: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

const unguarded = [Effect.void, () => Effect.void] as const;

const scenes = [
  { title: "First", duration: 1 },
  { title: "Second", duration: 1 },
];

const output = "joined.mp4";

const command = [
  "ffmpeg -loglevel error -f lavfi -i color=c=navy:s=160x90:r=30 -f lavfi -i sine=frequency=330",
  '-t "$CUTFAC_SCENE_DURATION" -c:v libx264 -pix_fmt yuv420p -c:a aac "$CUTFAC_SCENE_OUTPUT"',
].join(" ");

const rendersWith = (change: (ws: WorkspaceService) => Partial<WorkspaceService>) =>
  Effect.flatMap(Workspace, (ws) =>
    makeRenders.pipe(Effect.provideService(Workspace, { ...ws, ...change(ws) })),
  );

const sequenceOf = Effect.fnUntraced(function* (id: string) {
  const parent = yield* getItem(id);

  return yield* readSequence(parent, Option.getOrThrow(yield* activeBatch(parent)));
});

live(
  "interrupting the owner while the joined master is published still records the join",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Scenes" });
      const dest = `${item.dir}/${output}`;
      const moved = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      const jobs = yield* rendersWith((real) => ({
        importFile: (source, to) =>
          to === dest
            ? real
                .importFile(source, to)
                .pipe(
                  Effect.andThen(Deferred.succeed(moved, undefined)),
                  Effect.andThen(Deferred.await(release)),
                )
            : real.importFile(source, to),
      }));

      const task = yield* jobs
        .runOwned({ item: item.id, command, output, scenes }, ...unguarded)
        .pipe(Effect.forkChild);

      yield* Deferred.await(moved);

      const stopping = yield* Fiber.interrupt(task).pipe(
        Effect.forkChild({ startImmediately: true }),
      );

      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(stopping);

      expect(Option.getOrThrow(yield* readRender(item.id))).toMatchObject({
        status: "done",
        code: 0,
        output,
      });
      const sequence = yield* sequenceOf(item.id);
      expect(sequence.joined).toBeTrue();
      expect(sameFile(sequence.master, yield* ws.stat(dest))).toBeTrue();
    }),
  20000,
);

live(
  "a scene sequence that can't be saved after the join is a warning in the done render's log",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Scenes" });

      const jobs = yield* rendersWith((real) => ({
        writeYaml: (file, schema, value) =>
          file.endsWith("/sequence.yaml") &&
          Predicate.hasProperty(value, "joined") &&
          value.joined === true
            ? Effect.fail(new WorkspaceError({ message: "Disk full" }))
            : real.writeYaml(file, schema, value),
      }));

      const state = yield* jobs.runOwned({ item: item.id, command, output, scenes }, ...unguarded);

      expect(state).toMatchObject({ status: "done", code: 0, output });
      expect(state.log).toContain("MP4 saved. Could not save its scene sequence: Disk full");
      expect(Option.getOrThrow(yield* readRender(item.id))).toEqual(state);
      expect((yield* sequenceOf(item.id)).joined).toBeFalse();
    }),
  20000,
);
