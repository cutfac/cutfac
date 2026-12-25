import {
  type Cause,
  Context,
  Effect,
  Fiber,
  Layer,
  type Option,
  Queue,
  Ref,
  Stdio,
  Stream,
} from "effect";
import { ChildProcessSpawner } from "effect/process";
import { TestClock } from "effect/testing";

import { TICK } from "../src/core/renderState.ts";
import type { RunToken } from "../src/core/runOwnership.ts";
import { McpRenders } from "../src/mcp/renderJobs.ts";
import { RenderStdio } from "../src/mcp/renderStdio.ts";
import { McpRun } from "../src/mcp/runGuard.ts";
import { eventually } from "./effect.ts";

/** A render command that keeps its process, and so its pid, until it is killed. */
export const BLOCKING = "exec /usr/bin/tail -f /dev/null";

/**
 * One MCP session's renders, as the CLI wires them, over a stdin the test can end. `spawned`
 * takes the pid of the next render process anyone in the test starts through `spawner`.
 */
export const mcpSession = Effect.fnUntraced(function* (token: Option.Option<RunToken>) {
  const pids = yield* Queue.unbounded<number>();
  const stdin = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const real = yield* ChildProcessSpawner.ChildProcessSpawner;

  const spawner = ChildProcessSpawner.make((command) =>
    Effect.tap(real.spawn(command), (handle) => Queue.offer(pids, handle.pid)),
  );

  const context = yield* Layer.build(
    McpRenders.layer.pipe(
      Layer.provideMerge(Layer.merge(RenderStdio.layer, McpRun.layer(token))),
      Layer.provide(Stdio.layerTest({ stdin: Stream.fromQueue(stdin) })),
      Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
    ),
  );

  // The MCP server reads stdin; its end is what tells the session the client left.
  yield* Context.get(context, Stdio.Stdio).stdin.pipe(Stream.runDrain, Effect.forkScoped);

  return {
    render: Context.get(context, McpRenders).render,
    spawner,
    spawned: Queue.take(pids),
    disconnect: Queue.end(stdin),
  };
});

/** Moves the test clock in 40-second steps, as a render call's own wait would, until `call` ends. */
export const pumped = Effect.fnUntraced(function* <A, E>(call: Fiber.Fiber<A, E>) {
  const clock = yield* TestClock.testClockWith(Effect.succeed);

  yield* eventually(
    Effect.andThen(
      clock.adjust("40 seconds"),
      Effect.sync(() => call.pollUnsafe() !== undefined),
    ),
  );

  return yield* Fiber.join(call);
});

/** Moves the test clock one TICK at a time, `ticks` times at most; whether `call` has ended. */
export const ticked = Effect.fnUntraced(function* <A, E>(call: Fiber.Fiber<A, E>, ticks: number) {
  const clock = yield* TestClock.testClockWith(Effect.succeed);
  const moved = yield* Ref.make(0);

  yield* eventually(
    Effect.gen(function* () {
      yield* clock.adjust(TICK);

      return (
        call.pollUnsafe() !== undefined || (yield* Ref.updateAndGet(moved, (n) => n + 1)) >= ticks
      );
    }),
  );

  return call.pollUnsafe() !== undefined;
});

export const kill = (pid: number) => Effect.sync(() => process.kill(pid, "SIGTERM"));
