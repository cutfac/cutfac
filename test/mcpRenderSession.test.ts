import { expect } from "bun:test";

import { Effect, Fiber, Option, Predicate, Schedule } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { TestClock } from "effect/testing";

import { CommandFailed, Conflict } from "../src/core/errors.ts";
import { addFeedback, createItem } from "../src/core/items.ts";
import { makeRenders, readRender, type RenderInput, type RenderState } from "../src/core/render.ts";
import { stopPath } from "../src/core/renderState.ts";
import { processAlive } from "../src/core/runOwnership.ts";
import type { AgentRun } from "../src/core/schema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { boardRun, changeFeedback } from "./mcpGuardSupport.ts";
import { BLOCKING, kill, mcpSession, pumped, ticked } from "./mcpRenderProcess.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("mcp render session"));

const revocations: ReadonlyArray<readonly [string, (run: AgentRun) => AgentRun]> = [
  ["stops", (run) => ({ ...run, status: "stopped" })],
  ["moves to another host", (run) => ({ ...run, host: process.ppid })],
];

for (const [change, revoke] of revocations) {
  it.live(`a session's render dies with its call when the board run ${change}`, () =>
    Effect.gen(function* () {
      const { id } = yield* createItem({ title: "Owned" });
      const { feedback } = yield* addFeedback(id, { body: "Render it" });
      yield* changeFeedback(id, feedback.id, (entry) => ({ ...entry, run: boardRun("run-1") }));

      const mcp = yield* mcpSession(Option.some({ item: id, request: feedback.id, run: "run-1" }));

      const call = yield* mcp.render({ id, command: BLOCKING }).pipe(Effect.forkChild);
      const pid = yield* mcp.spawned;
      yield* changeFeedback(id, feedback.id, (entry) =>
        entry.run === undefined ? entry : { ...entry, run: revoke(entry.run) },
      );

      const error = yield* Effect.flip(Fiber.join(call)).pipe(Effect.timeout("5 seconds"));
      expect(error).toBeInstanceOf(Conflict);
      expect(yield* processAlive(pid)).toBeFalse();
    }),
  );
}

it.live("a session's render dies as soon as its MCP client disconnects", () =>
  Effect.gen(function* () {
    const { id } = yield* createItem({ title: "Disconnect" });
    const mcp = yield* mcpSession(Option.none());
    const call = yield* mcp.render({ id, command: BLOCKING }).pipe(Effect.forkChild);
    const pid = yield* mcp.spawned;
    yield* mcp.disconnect;

    const error = yield* Effect.flip(Fiber.join(call)).pipe(Effect.timeout("5 seconds"));
    expect(error).toBeInstanceOf(CommandFailed);
    expect(error.message).toContain("disconnected");
    expect(yield* processAlive(pid)).toBeFalse();
  }),
);

it.live("cancelling the tool call stops the render it started", () =>
  Effect.gen(function* () {
    const { id } = yield* createItem({ title: "Cancel" });
    const mcp = yield* mcpSession(Option.none());
    const call = yield* mcp.render({ id, command: BLOCKING }).pipe(Effect.forkChild);
    const pid = yield* mcp.spawned;
    yield* Fiber.interrupt(call);

    expect(yield* processAlive(pid)).toBeFalse();
    expect(Option.getOrThrow(yield* readRender(id)).status).toBe("stopped");
  }),
);

/** A render the board starts on `id` before the session asks, and its process. */
const boardRender = Effect.fnUntraced(function* (
  mcp: Effect.Success<ReturnType<typeof mcpSession>>,
  input: RenderInput,
) {
  const board = yield* makeRenders.pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, mcp.spawner),
  );

  const foreign = yield* board.start(input);

  return { foreign, pid: yield* mcp.spawned };
});

const untouched = Effect.fnUntraced(function* (foreign: RenderState, pid: number) {
  const ws = yield* Workspace;

  expect(yield* processAlive(pid)).toBeTrue();
  expect(Option.getOrThrow(yield* readRender(foreign.item))).toMatchObject({
    jobId: foreign.jobId,
    status: "running",
  });
  expect(yield* ws.exists(stopPath(foreign.item, foreign.jobId))).toBeFalse();
});

const followed = { command: BLOCKING, label: "board" };

it.effect("a render someone else started is followed, and never stopped, by the session", () =>
  Effect.gen(function* () {
    const { id } = yield* createItem({ title: "Foreign" });
    const mcp = yield* mcpSession(Option.none());
    const { foreign, pid } = yield* boardRender(mcp, { item: id, ...followed });
    const call = yield* mcp.render({ id, ...followed }).pipe(Effect.forkChild);

    expect((yield* pumped(call)).state).toMatchObject({ jobId: foreign.jobId, status: "running" });

    yield* mcp.disconnect;

    const error = yield* Effect.flip(mcp.render({ id })).pipe(
      Effect.timeout("3 seconds"),
      TestClock.withLive,
    );

    expect(error.message).toContain("disconnected");
    yield* untouched(foreign, pid);
  }),
);

/** A session of a live board run, following a render the board started, and a way to stop the run. */
const runFollowing = Effect.fnUntraced(function* () {
  const { id } = yield* createItem({ title: "Followed" });
  const { feedback } = yield* addFeedback(id, { body: "Render it" });
  yield* changeFeedback(id, feedback.id, (entry) => ({ ...entry, run: boardRun("run-1") }));
  const mcp = yield* mcpSession(Option.some({ item: id, request: feedback.id, run: "run-1" }));
  const { foreign, pid } = yield* boardRender(mcp, { item: id, ...followed });

  const stop = changeFeedback(id, feedback.id, (entry) =>
    entry.run === undefined ? entry : { ...entry, run: { ...entry.run, status: "stopped" } },
  );

  return { id, mcp, foreign, pid, stop };
});

const RUN_STOPPED = "This board run has stopped";

it.effect("a call following another render fails within a tick of its run stopping", () =>
  Effect.gen(function* () {
    const { id, mcp, foreign, pid, stop } = yield* runFollowing();
    const call = yield* mcp.render({ id, ...followed }).pipe(Effect.forkChild);

    expect(yield* ticked(call, 3)).toBeFalse();
    yield* stop;
    expect(yield* ticked(call, 6)).toBeTrue();

    const error = yield* Effect.flip(Fiber.join(call));
    expect(error).toBeInstanceOf(Conflict);
    expect(error.message).toContain(RUN_STOPPED);
    yield* untouched(foreign, pid);
  }),
);

it.effect("polling a followed render again after its run stopped fails before any wait", () =>
  Effect.gen(function* () {
    const { id, mcp, foreign, pid, stop } = yield* runFollowing();
    const first = yield* pumped(yield* mcp.render({ id, ...followed }).pipe(Effect.forkChild));
    expect(first.state).toMatchObject({ jobId: foreign.jobId, status: "running" });
    yield* stop;

    const poll = yield* mcp.render({ id }).pipe(Effect.forkChild);

    const error = yield* Fiber.join(poll).pipe(
      Effect.flip,
      Effect.timeout("2 seconds"),
      TestClock.withLive,
    );

    expect(error).toBeInstanceOf(Conflict);
    expect(error.message).toContain(RUN_STOPPED);
    yield* untouched(foreign, pid);
  }),
);

const shots = (first: string) => [
  { title: first, duration: 1 },
  { title: "Close", duration: 1 },
];

it.effect("a scene render someone else started is never taken for this session's scenes", () =>
  Effect.gen(function* () {
    const { id } = yield* createItem({ title: "Scenes" });
    const mcp = yield* mcpSession(Option.none());
    const asked = { ...followed, output: "Scenes.mp4" };
    const { foreign, pid } = yield* boardRender(mcp, { item: id, ...asked, scenes: shots("Open") });
    const call = yield* mcp.render({ id, ...asked, scenes: shots("Hook") }).pipe(Effect.forkChild);

    const error = yield* Fiber.join(call).pipe(
      Effect.flip,
      Effect.timeout("2 seconds"),
      TestClock.withLive,
    );

    expect(error).toBeInstanceOf(Conflict);
    expect(error.message).toContain("Another render is running");
    yield* untouched(foreign, pid);
  }),
);

it.live("every field of a command names the render it asks for", () =>
  Effect.gen(function* () {
    const { id, dir } = yield* createItem({ title: "Identity" });
    const mcp = yield* mcpSession(Option.none());
    const pending = { id, command: BLOCKING, label: "a", output: `${dir}/a.mp4` };
    const call = yield* mcp.render(pending).pipe(Effect.forkChild);
    const pid = yield* mcp.spawned;

    for (const change of [
      { command: "echo other" },
      { cwd: dir },
      { output: `${dir}/b.mp4` },
      { label: "b" },
      {
        scenes: [
          { title: "One", duration: 1 },
          { title: "Two", duration: 1 },
        ],
      },
    ]) {
      const error = yield* Effect.flip(mcp.render({ ...pending, ...change })).pipe(
        Effect.timeout("2 seconds"),
      );

      expect(error.message).toContain("A different render is pending");
    }

    expect(yield* processAlive(pid)).toBeTrue();
    yield* Fiber.interrupt(call);
  }),
);

it.effect("a render that outlived its wait answers this session once, then makes way", () =>
  Effect.gen(function* () {
    const { id } = yield* createItem({ title: "Settled" });
    const mcp = yield* mcpSession(Option.none());
    const request = { id, command: BLOCKING, label: "x" };

    const outlived = Effect.gen(function* () {
      const call = yield* mcp.render(request).pipe(Effect.forkChild);
      const pid = yield* mcp.spawned;
      const { state } = yield* pumped(call);
      expect(state.status).toBe("running");
      yield* kill(pid);

      return state;
    });

    const first = yield* outlived;
    expect((yield* mcp.render({ id })).state).toMatchObject({
      jobId: first.jobId,
      status: "failed",
    });

    const second = yield* outlived;
    expect(second.jobId).not.toBe(first.jobId);
    expect((yield* mcp.render(request)).state).toMatchObject({
      jobId: second.jobId,
      status: "failed",
    });

    const third = yield* outlived;
    const other = { id, command: "echo replaced" };

    const replaced = yield* mcp.render(other).pipe(
      Effect.retry({
        while: (error) => Predicate.isTagged(error, "Conflict"),
        schedule: Schedule.spaced("5 millis"),
      }),
      Effect.timeout("3 seconds"),
      TestClock.withLive,
    );

    expect(replaced.state).toMatchObject({ command: other.command, status: "done" });
    expect(replaced.state.jobId).not.toBe(third.jobId);
  }),
);
