import { expect } from "bun:test";
import { join } from "node:path";

import { Effect, Option, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { SKILL_PATHS } from "../src/core/skill.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const CLI = join(import.meta.dir, "../src/cli.ts");

it.live(
  "an inherited persistent MCP server refuses a board launch without --run before syncing skills",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      yield* ws.mkdir("home/bin");
      const home = yield* ws.abs("home");

      const command = ChildProcess.make(
        process.execPath,
        ["--no-env-file", CLI, "mcp", "--workspace", ws.root, "--no-feedback"],
        {
          cwd: ws.root,
          env: { HOME: home, PATH: join(home, "bin"), CUTFAC_ACP_BOARD: "1" },
          extendEnv: false,
          stdin: "ignore",
          killSignal: "SIGKILL",
        },
      );

      const result = yield* Effect.gen(function* () {
        const child = yield* spawner.spawn(command);

        return yield* Effect.all(
          {
            code: child.exitCode,
            stdout: child.stdout.pipe(Stream.runCount),
            stderr: child.stderr.pipe(Stream.decodeText(), Stream.mkString),
          },
          { concurrency: "unbounded" },
        );
      }).pipe(Effect.scoped, Effect.timeoutOption("5 seconds"));

      for (const path of SKILL_PATHS) expect(yield* ws.exists(path)).toBe(false);
      const { code, stdout, stderr } = Option.getOrThrow(result);

      expect(code).toBeGreaterThan(0);
      expect(stdout).toBe(0);
      expect(/\bboard\b/i.test(stderr)).toBe(true);
      expect(/--run|inject|provided|supplied|use\b.*\bserver/i.test(stderr)).toBe(true);
    }),
  10_000,
);
