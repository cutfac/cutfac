import { expect } from "bun:test";

import { Effect, Fiber, Option } from "effect";

import { createItem } from "../src/core/items.ts";
import { makeRenders, readRender, requestStop } from "../src/core/render.ts";
import { processAlive } from "../src/core/runOwnership.ts";
import { Workspace } from "../src/core/workspace.ts";
import { eventually, testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const unguarded = [Effect.void, () => Effect.void] as const;

const pidIn = Effect.fnUntraced(function* (file: string) {
  const ws = yield* Workspace;
  const text = Effect.option(ws.readText(file));

  yield* eventually(
    Effect.map(
      text,
      Option.exists((written) => written.endsWith("\n")),
    ),
  );

  return Number((yield* ws.readText(file)).trim());
});

/** A process the fixture started, killed when the test ends if it is still there. */
const workerIn = Effect.fnUntraced(function* (file: string) {
  const pid = yield* pidIn(file);
  const kill = Effect.ignore(Effect.try(() => process.kill(pid, "SIGKILL")));
  yield* Effect.addFinalizer(() =>
    Effect.flatMap(processAlive(pid), (alive) => (alive ? kill : Effect.void)),
  );

  return pid;
});

const waitFor = (file: string) => `while [ ! -f ${file} ]; do sleep 0.02; done`;

const gone = (pid: number) => eventually(Effect.map(processAlive(pid), (alive) => !alive));

it.live(
  "a stop request while a descendant holds the output open stops the owned command",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Clip" });
      const jobs = yield* makeRenders;

      const command =
        "echo $$ > shell.pid; /usr/bin/tail -f /dev/null & echo $! > worker.pid; echo started; exit 0";

      const task = yield* jobs
        .runOwned({ item: item.id, command }, ...unguarded)
        .pipe(Effect.forkChild);

      const shell = yield* pidIn("shell.pid");
      const worker = yield* workerIn("worker.pid");
      yield* gone(shell);
      expect(yield* processAlive(worker)).toBeTrue();

      yield* requestStop(item.id);
      const state = yield* Fiber.join(task).pipe(Effect.timeout("5 seconds"));

      expect(state.status).toBe("stopped");
      expect(Option.getOrThrow(yield* readRender(item.id))).toEqual(state);
      yield* gone(worker);
    }).pipe(Effect.timeout("10 seconds")),
  15000,
);

it.live(
  "an owned command keeps reporting output after its shell exits and ends done once drained",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Clip" });
      const jobs = yield* makeRenders;

      const command = `echo $$ > shell.pid; echo first; (${waitFor("release")}; echo late; ${waitFor("finish")}) & echo $! > worker.pid; exit 0`;

      const task = yield* jobs
        .runOwned({ item: item.id, command }, ...unguarded)
        .pipe(Effect.forkChild);

      const shell = yield* pidIn("shell.pid");
      const worker = yield* workerIn("worker.pid");
      yield* gone(shell);
      yield* ws.writeText("release", "");

      yield* eventually(
        Effect.map(
          readRender(item.id),
          Option.exists((state) => state.status === "running" && state.log.includes("late")),
        ),
      );

      yield* ws.writeText("finish", "");
      const state = yield* Fiber.join(task);

      expect(state).toMatchObject({ status: "done", code: 0, log: ["first", "late"] });
      expect(Option.getOrThrow(yield* readRender(item.id))).toEqual(state);
      yield* gone(worker);
    }).pipe(Effect.timeout("10 seconds")),
  15000,
);
