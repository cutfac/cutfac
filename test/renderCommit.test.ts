import { expect } from "bun:test";

import { Deferred, Effect, Fiber, Option, Ref } from "effect";

import type { FrameRange } from "../src/core/composition.ts";
import { exportPlan } from "../src/core/compositionExport.ts";
import { directory } from "../src/core/compositionRevision.ts";
import { latest } from "../src/core/compositionSnapshot.ts";
import { encodeFilm, liveComposition, saveFilm, sourceFile } from "../src/core/compositionStore.ts";
import { WorkspaceError } from "../src/core/errors.ts";
import { fileKey } from "../src/core/fileName.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { makeRenders, readRender, RENDERS_DIR, requestStop } from "../src/core/render.ts";
import { processAlive } from "../src/core/runOwnership.ts";
import { Workspace, type WorkspaceService } from "../src/core/workspace.ts";
import { cut, it, live, publish } from "./compositionTimingSupport.ts";
import { eventually } from "./effect.ts";

const rendersWith = (change: (ws: WorkspaceService) => Partial<WorkspaceService>) =>
  Effect.flatMap(Workspace, (ws) =>
    makeRenders.pipe(Effect.provideService(Workspace, { ...ws, ...change(ws) })),
  );

const draft = Effect.fnUntraced(function* (range?: FrameRange) {
  const created = yield* createItem({ title: "Commit" });
  const revision = yield* saveFilm(created, cut([], 12), undefined);
  const item = yield* getItem(created.id);
  const composition = yield* exportPlan(item, revision, range);

  return { item, input: { item: item.id, composition } };
});

const unguarded = [Effect.void, () => Effect.void] as const;

live(
  "a stop request landing right after the master is published still ends the render done",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, input } = yield* draft();
      const master = `${item.dir}/${input.composition.output}`;

      const jobs = yield* rendersWith((real) => ({
        publish: (from, to) =>
          real
            .publish(from, to)
            .pipe(
              Effect.tap(() =>
                to === master
                  ? requestStop(item.id).pipe(Effect.provideService(Workspace, real))
                  : Effect.void,
              ),
            ),
      }));

      const state = yield* jobs.runFilm(input, ...unguarded);

      expect(state).toMatchObject({ status: "done", digest: yield* ws.digest(master) });
      expect(Option.getOrThrow(yield* readRender(item.id))).toEqual(state);
    }),
  20000,
);

live(
  "interrupting the owner right after a range is published saves the render done",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, input } = yield* draft({ from: 3, until: 9 });
      const dest = `${item.dir}/${input.composition.output}`;
      const moved = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      const jobs = yield* rendersWith((real) => ({
        publish: (from, to) =>
          to === dest
            ? real
                .publish(from, to)
                .pipe(
                  Effect.andThen(Deferred.succeed(moved, undefined)),
                  Effect.andThen(Deferred.await(release)),
                )
            : real.publish(from, to),
      }));

      const task = yield* jobs.runFilm(input, ...unguarded).pipe(Effect.forkChild);
      yield* Deferred.await(moved);

      const stopping = yield* Fiber.interrupt(task).pipe(
        Effect.forkChild({ startImmediately: true }),
      );

      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(stopping);

      expect(Option.getOrThrow(yield* readRender(item.id))).toMatchObject({
        status: "done",
        output: input.composition.output,
        digest: yield* ws.digest(dest),
        reuse: { encoded: 6, reused: 0 },
      });
      expect(Option.isNone(yield* jobs.current(item.id))).toBeTrue();
    }),
  20000,
);

live(
  "a download copy that fails after the master is published is a warning on a done render",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, input } = yield* draft();

      const jobs = yield* rendersWith((real) => ({
        digest: (file) =>
          file.includes("/history/compositions/") && file.endsWith(".mp4")
            ? Effect.fail(new WorkspaceError({ message: "Disk full" }))
            : real.digest(file),
      }));

      const state = yield* jobs.runFilm(input, ...unguarded);

      expect(state).toMatchObject({
        status: "done",
        digest: yield* ws.digest(`${item.dir}/${input.composition.output}`),
      });
      expect(state.log).toContain("MP4 saved. Could not keep a copy for downloads: Disk full");
    }),
  20000,
);

live(
  "a failed write of the done state is retried instead of reported as failed",
  () =>
    Effect.gen(function* () {
      const { item, input } = yield* draft();
      const saved = `${RENDERS_DIR}/${fileKey(item.id)}.json`;
      const failed = yield* Ref.make(false);

      const jobs = yield* rendersWith((real) => ({
        writeText: (file, text) =>
          file === saved && text.includes('"status": "done"')
            ? Effect.flatMap(Ref.getAndSet(failed, true), (again) =>
                again
                  ? real.writeText(file, text)
                  : Effect.fail(new WorkspaceError({ message: "Disk busy" })),
              )
            : real.writeText(file, text),
      }));

      const state = yield* jobs.runFilm(input, ...unguarded);

      expect(yield* Ref.get(failed)).toBeTrue();
      expect(state.status).toBe("done");
      expect(Option.getOrThrow(yield* readRender(item.id))).toEqual(state);
    }),
  20000,
);

it.live("a finished render whose final state can't be saved says so in the state it returns", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Clip" });
    const saved = `${RENDERS_DIR}/${fileKey(item.id)}.json`;

    const jobs = yield* rendersWith((real) => ({
      writeText: (file, text) =>
        file === saved && text.includes('"status": "done"')
          ? Effect.fail(new WorkspaceError({ message: "Disk busy" }))
          : real.writeText(file, text),
    }));

    const state = yield* jobs.runOwned({ item: item.id, command: "echo hi" }, ...unguarded);

    expect(state).toMatchObject({
      status: "done",
      code: 0,
      log: ["hi", "The render ended done, but its final state could not be saved."],
    });
  }),
);

live(
  "a draft changed after both snapshots are staged rolls them back and keeps the master",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Commit" });
      yield* publish(item, cut([], 12));
      const master = `${item.dir}/Master.mp4`;
      const current = Option.getOrThrow(yield* liveComposition(item));
      const revision = yield* saveFilm(item, cut([], 18), current.revision);
      const composition = yield* exportPlan(yield* getItem(item.id), revision);
      const newer = yield* encodeFilm(cut([], 24)).pipe(Effect.orDie);
      const rewritten = yield* Ref.make(false);
      const snapshots = Effect.map(ws.list(directory(item)), (all) => all.map(({ name }) => name));

      const before = {
        master: yield* ws.digest(master),
        latest: yield* ws.readText(latest(item)),
        snapshots: yield* snapshots,
      };

      const jobs = yield* rendersWith((real) => ({
        writeText: (file, text) =>
          real
            .writeText(file, text)
            .pipe(
              Effect.andThen(
                file === latest(item)
                  ? Effect.flatMap(Ref.getAndSet(rewritten, true), (done) =>
                      done ? Effect.void : real.writeText(sourceFile(item), newer),
                    )
                  : Effect.void,
              ),
            ),
      }));

      const state = yield* jobs.runFilm({ item: item.id, composition }, ...unguarded);

      expect(yield* Ref.get(rewritten)).toBeTrue();
      expect(state.status).toBe("failed");
      expect(yield* ws.digest(master)).toBe(before.master);
      expect(yield* ws.readText(latest(item))).toBe(before.latest);
      expect(yield* snapshots).toEqual(before.snapshots);
    }),
  30000,
);

it.live("interrupting an owned command kills its process and saves the render stopped", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Clip" });
    const jobs = yield* makeRenders;
    const command = "echo $$ > pid.txt && exec /usr/bin/tail -f pid.txt";
    const pidText = Effect.option(ws.readText("pid.txt"));

    const task = yield* jobs
      .runOwned({ item: item.id, command }, ...unguarded)
      .pipe(Effect.forkChild);

    yield* eventually(
      Effect.map(
        pidText,
        Option.exists((text) => text.endsWith("\n")),
      ),
    );
    const pid = Number((yield* ws.readText("pid.txt")).trim());
    expect(yield* processAlive(pid)).toBeTrue();

    yield* Fiber.interrupt(task);

    yield* eventually(Effect.map(processAlive(pid), (alive) => !alive));
    expect(Option.getOrThrow(yield* readRender(item.id)).status).toBe("stopped");
  }).pipe(Effect.timeout("10 seconds")),
);
