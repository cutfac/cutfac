import { expect } from "bun:test";

import { Deferred, Effect, Exit, Fiber, Layer, Option, Queue, Ref, Scope } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { defineVideo } from "../src/core/composition.ts";
import { latest } from "../src/core/compositionSnapshot.ts";
import { saveFilm } from "../src/core/compositionStore.ts";
import { newUuid } from "../src/core/crypto.ts";
import { CommandFailed, Conflict, InvalidRequest, StaleRevision } from "../src/core/errors.ts";
import { planFilm } from "../src/core/filmRender.ts";
import { GpuFrameExporter, type GpuFrameJob } from "../src/core/gpuFrameExporter.ts";
import { addFeedback, createItem } from "../src/core/items.ts";
import { ffmpeg } from "../src/core/media.ts";
import { makeRenders, readRender, type RenderState, requestStop } from "../src/core/render.ts";
import { stopPath, writeRender } from "../src/core/renderState.ts";
import { Workspace } from "../src/core/workspace.ts";
import { cut, it, live } from "./compositionTimingSupport.ts";

const film = (exposure = 1) => {
  const base = cut([], 12);

  return defineVideo({
    ...base,
    scenes: base.scenes.map((scene) => ({ ...scene, grade: { exposure } })),
  });
};

const draft = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "Graded" });
  const revision = yield* saveFilm(item, film(), undefined);
  const intent = { id: item.id, revision, publish: true };
  const { plan } = yield* planFilm(intent);

  return { item, intent, input: { item: item.id, composition: plan } };
});

it.live("only a current full GPU render needs explicit publication; focus is film-relative", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Draft" });
    const id = item.id;
    const cpu = yield* saveFilm(item, cut([], 12), undefined);
    expect((yield* planFilm({ id, revision: cpu })).gpu).toBeFalse();
    expect((yield* planFilm({ id, revision: cpu, publish: true })).plan.output).toBe("Master.mp4");
    expect(yield* Effect.flip(planFilm({ id, revision: cpu, publish: false }))).toBeInstanceOf(
      InvalidRequest,
    );
    const revision = yield* saveFilm(item, film(), cpu);
    expect(yield* Effect.flip(planFilm({ id, revision: cpu }))).toBeInstanceOf(StaleRevision);
    const range = { from: 0, until: 4 };

    for (const options of [
      {},
      { publish: false },
      { range, publish: true },
      { range, focus: 12 },
      { range: { from: 5, until: 5 } },
      { range: { from: 0, until: 13 } },
    ]) {
      expect(yield* Effect.flip(planFilm({ id, revision, ...options }))).toBeInstanceOf(
        InvalidRequest,
      );
    }

    expect(yield* planFilm({ id, revision, range, focus: 11 })).toMatchObject({
      gpu: true,
      plan: { output: `review/ranges/${revision}-0-4.mp4`, focus: 11 },
    });
    const full = { id, revision, publish: true };
    expect((yield* planFilm(full)).plan.record).toBeTrue();
    yield* addFeedback(id, { body: "Keep this edit open" });
    expect((yield* planFilm(full)).plan.record).toBeFalse();
  }),
);

const denied = Effect.fail(new Conflict({ message: "Render revoked." }));

it.live("a legacy owner starting during admission keeps its running state and stop request", () =>
  Effect.gen(function* () {
    const { item, input } = yield* draft();
    const ws = yield* Workspace;
    const jobs = yield* makeRenders;
    const checking = yield* Deferred.make<void>();
    const proceed = yield* Deferred.make<void>();
    const guard = Effect.andThen(Deferred.succeed(checking, undefined), Deferred.await(proceed));

    const task = yield* jobs
      .runFilm(input, guard, () => Effect.void)
      .pipe(Effect.flip, Effect.forkChild);

    yield* Deferred.await(checking);

    const foreign: RenderState = {
      item: item.id,
      owner: process.ppid,
      command: "legacy renderer",
      cwd: "",
      status: "running",
      startedAt: 1,
      progress: { stage: "frames" },
      log: [],
    };

    yield* writeRender(foreign);
    yield* requestStop(item.id);
    yield* Deferred.succeed(proceed, undefined);
    expect(yield* Fiber.join(task)).toBeInstanceOf(Conflict);
    expect(Option.getOrThrow(yield* jobs.current(item.id))).toEqual(foreign);
    expect(yield* ws.exists(stopPath(item.id))).toBeTrue();
  }).pipe(Effect.timeout("4 seconds")),
);

it.live(
  "competing owners cannot both start or take a replacement's saved state and stop request",
  () =>
    Effect.gen(function* () {
      const { item, input } = yield* draft();
      const ws = yield* Workspace;
      const other = yield* Layer.build(Workspace.layer(ws.root));
      const one = yield* makeRenders;
      const two = yield* makeRenders.pipe(Effect.provideContext(other));
      expect(yield* Effect.flip(one.runFilm(input, denied, () => Effect.void))).toBeInstanceOf(
        Conflict,
      );
      expect(Option.isNone(yield* readRender(item.id))).toBeTrue();

      const ready = yield* Deferred.make<RenderState>();
      const rejected = yield* Deferred.make<void>();

      const progress = (state: RenderState) =>
        Effect.andThen(Deferred.succeed(ready, state), Effect.never);

      const race = yield* Effect.forEach(
        [one, two],
        (jobs) =>
          jobs
            .runFilm(input, Effect.void, progress)
            .pipe(
              Effect.catchTag("Conflict", () =>
                Effect.as(Deferred.succeed(rejected, undefined), null),
              ),
            ),
        { concurrency: 2 },
      ).pipe(Effect.forkChild);

      const running = yield* Deferred.await(ready);
      yield* Deferred.await(rejected);
      const replacement = { ...running, jobId: yield* newUuid };
      yield* writeRender(replacement);
      yield* requestStop(item.id);
      const states = yield* Fiber.join(race);
      const result = states.find((state) => state !== null);

      expect(result?.status).toBe("failed");
      expect(result?.jobId).toBe(running.jobId);
      expect(Option.getOrThrow(yield* readRender(item.id))).toMatchObject({
        jobId: replacement.jobId,
        status: "running",
      });
      expect(yield* ws.exists(stopPath(item.id, replacement.jobId))).toBeTrue();
    }).pipe(Effect.timeout("4 seconds")),
);

live(
  "disconnect, stop, revocation and service close retire the actual GPU worker before retry",
  () =>
    Effect.gen(function* () {
      const { item, input } = yield* draft();
      const ws = yield* Workspace;
      const scope = yield* Scope.fork(yield* Effect.scope);
      const started = yield* Queue.unbounded<void>();
      const busy = yield* Ref.make(false);
      const revoked = yield* Ref.make(false);
      const guard = Effect.flatMap(Ref.get(revoked), (closed) => (closed ? denied : Effect.void));

      const rendering = Effect.gen(function* () {
        yield* Ref.set(busy, true);
        yield* Queue.offer(started, undefined);

        return yield* Effect.never;
      }).pipe(Effect.ensuring(Ref.set(busy, false)));

      const jobs = yield* makeRenders.pipe(
        Effect.provideService(GpuFrameExporter, {
          compatibility: () => Effect.succeed("test"),
          render: () => rendering,
        }),
        Scope.provide(scope),
      );

      for (const reason of ["disconnect", "stop", "revoked", "close"]) {
        yield* Ref.set(revoked, false);
        const progress = yield* Queue.unbounded<RenderState>();

        const task = yield* jobs
          .runFilm(input, guard, (state) => Effect.asVoid(Queue.offer(progress, state)))
          .pipe(Effect.forkChild);

        const initial = yield* Queue.take(progress);
        yield* Queue.take(started);
        expect(initial.status).toBe("running");

        if (reason === "disconnect") {
          expect((yield* Queue.take(progress)).jobId).toBe(initial.jobId);
          yield* Fiber.interrupt(task);
        } else {
          if (reason === "stop") yield* requestStop(item.id);

          if (reason === "revoked") yield* Ref.set(revoked, true);

          if (reason === "close") yield* Scope.close(scope, Exit.void);
          expect((yield* Fiber.join(task)).jobId).toBe(initial.jobId);
        }

        const state = Option.getOrThrow(yield* readRender(item.id));
        expect(state.status).toBe(reason === "revoked" ? "failed" : "stopped");
        expect(state.jobId).toBe(initial.jobId);
        expect(yield* ws.exists(stopPath(item.id, initial.jobId))).toBeFalse();
        expect(yield* Ref.get(busy)).toBeFalse();
        expect(Option.isNone(yield* jobs.current(item.id))).toBeTrue();
      }
    }).pipe(Effect.timeout("12 seconds")),
  15000,
);

const encoder = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const render = Effect.fnUntraced(
    function* ({ destination, range, film: source }: GpuFrameJob) {
      const ws = yield* Workspace;
      const color = source.scenes[0]?.grade?.exposure === 1 ? "red" : "blue";
      yield* ffmpeg([
        "-f",
        "lavfi",
        "-i",
        `color=c=${color}:s=160x90:r=30`,
        "-frames:v",
        String(range.until - range.from),
        "-an",
        "-c:v",
        "libx264",
        "-bf",
        "0",
        "-pix_fmt",
        "yuv420p",
        yield* ws.abs(destination),
      ]).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
    },
    Effect.mapError((error) => new CommandFailed({ message: error.message })),
  );

  return GpuFrameExporter.of({ compatibility: () => Effect.succeed("test"), render });
});

live(
  "range, full and cached results identify verified bytes; revocation at the move restores the prior master",
  () =>
    Effect.gen(function* () {
      const { item, intent, input } = yield* draft();
      const ws = yield* Workspace;
      const revoked = yield* Ref.make(false);
      const guard = Effect.flatMap(Ref.get(revoked), (closed) => (closed ? denied : Effect.void));
      const jobs = yield* makeRenders.pipe(Effect.provideService(GpuFrameExporter, yield* encoder));
      const range = { from: 3, until: 9 };
      const clip = yield* planFilm({ id: item.id, revision: intent.revision, range });

      const review = yield* jobs.runFilm(
        { ...input, composition: clip.plan },
        guard,
        () => Effect.void,
      );

      const output = `${item.dir}/${input.composition.output}`;

      expect(review.status).toBe("done");
      expect(review.digest).toBe(yield* ws.digest(`${item.dir}/${review.output}`));
      expect(yield* ws.exists(output)).toBeFalse();
      const run = jobs.runFilm(input, guard, () => Effect.void);
      const master = yield* run;
      const original = yield* ws.digest(output);
      const snapshot = yield* ws.digest(latest(item));
      expect(master).toMatchObject({
        status: "done",
        revision: intent.revision,
        output: film().output,
        digest: original,
      });
      expect(yield* run).toMatchObject({
        status: "done",
        digest: original,
        mixed: false,
        reuse: { encoded: 0, reused: 12 },
      });

      const revision = yield* saveFilm(item, film(2), intent.revision);
      const next = yield* planFilm({ ...intent, revision });

      const guarded = yield* makeRenders.pipe(
        Effect.provideService(GpuFrameExporter, yield* encoder),
        Effect.provideService(Workspace, {
          ...ws,
          writeText: (path, text) =>
            ws
              .writeText(path, text)
              .pipe(
                Effect.tap(() => (path === latest(item) ? Ref.set(revoked, true) : Effect.void)),
              ),
        }),
      );

      const failed = yield* guarded.runFilm(
        { ...input, composition: next.plan },
        guard,
        () => Effect.void,
      );

      expect(yield* Ref.get(revoked)).toBeTrue();
      expect(failed.status).toBe("failed");
      expect(yield* ws.digest(output)).toBe(original);
      expect(yield* ws.digest(latest(item))).toBe(snapshot);
    }),
  20000,
);
