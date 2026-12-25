import { describe, expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { Effect, Exit, Layer, Schema, Scope, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { AgentProcesses } from "../src/core/agentProcesses.ts";
import { agentProcessesLayer } from "../src/desktopPeer.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(Layer.merge(BunServices.layer, agentProcessesLayer));

const tree = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const agent = yield* spawner.spawn(
    ChildProcess.make("/bin/sh", ["-c", `/bin/sh -c 'echo $$; read -r end'; :`], {
      cwd: "/",
      env: {},
      stdin: "pipe",
      stderr: "ignore",
    }),
  );

  const peer = yield* agent.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.flatMap(Schema.decodeEffect(Schema.FiniteFromString)),
  );

  return { agent, peer };
});

describe.if(process.platform === "darwin")("desktop run ownership", () => {
  it.live("only the current attempt's live tree owns the exact run until revoked", () =>
    Effect.gen(function* () {
      const processes = yield* AgentProcesses;
      const token = { item: "film", request: "edit", run: "one" };
      const first = yield* tree;
      const retry = yield* tree;
      const old = yield* Scope.fork(yield* Effect.scope);

      yield* Scope.provide(processes.track(token, first.agent.pid), old);
      expect(yield* processes.owns(token, first.peer)).toBe(true);
      expect(yield* processes.owns(token, retry.peer)).toBe(false);
      expect(yield* processes.owns({ ...token, request: "other" }, first.peer)).toBe(false);
      expect(yield* processes.owns({ ...token, run: "two" }, first.peer)).toBe(false);

      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* processes.track(token, retry.agent.pid);
          expect(yield* processes.owns(token, first.peer)).toBe(false);
          yield* Scope.close(old, Exit.void);
          expect(yield* processes.owns(token, retry.peer)).toBe(true);
        }),
      );

      expect(yield* retry.agent.isRunning).toBe(true);
      expect(yield* processes.owns(token, retry.peer)).toBe(false);
    }),
  );
});
