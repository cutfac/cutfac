import { type Duration, Effect, FileSystem, Option, Path, Predicate, Stream } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { envVar } from "./env.ts";
import { CommandFailed } from "./errors.ts";

export interface RunOptions {
  readonly cwd?: string;
  /** Written to the process's stdin, which is closed after it, or when the stream ends. */
  readonly stdin?: string | Stream.Stream<Uint8Array, PlatformError> | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly extendEnv?: boolean;
  /** How long a command stopped early may take to exit before it is killed; unbounded when unset. */
  readonly forceKillAfter?: Duration.Input | undefined;
}

export interface CommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const ANYONE_MAY_RUN = 0o111;

export const whichIn = (name: string, searchPath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const delimiter = path.sep === "\\" ? ";" : ":";

    for (const dir of searchPath.split(delimiter).filter((entry) => entry !== "")) {
      const candidate = path.join(dir, name);
      const info = yield* Effect.option(fs.stat(candidate));

      if (
        Option.isSome(info) &&
        info.value.type === "File" &&
        (info.value.mode & ANYONE_MAY_RUN) !== 0
      ) {
        return Option.some(candidate);
      }
    }

    return Option.none<string>();
  });

/**
 * The absolute path of `name` on PATH, if it is installed. PATH comes from the config provider, so
 * a test can point it at fake programs.
 */
export const which = (name: string) =>
  Effect.gen(function* () {
    const found = yield* whichIn(
      name,
      Option.getOrElse(yield* envVar("PATH"), () => ""),
    );

    if ((name !== "opencode" && name !== "agy") || Option.isSome(found)) return found;
    const home = yield* envVar("HOME");

    if (Option.isNone(home)) return Option.none<string>();

    const dir = name === "agy" ? ".local" : ".opencode";

    return yield* whichIn(name, (yield* Path.Path).join(home.value, dir, "bin"));
  });

/** Where the program at `bin` really lives, past the links that put it on PATH; `bin` if unreadable. */
export const realProgram = Effect.fnUntraced(function* (bin: string) {
  const fs = yield* FileSystem.FileSystem;

  return yield* fs.realPath(bin).pipe(Effect.orElseSucceed(() => bin));
});

/** Why a command could not start: a missing binary reads better than a raw spawn error. */
export const spawnFailure = (command: string) => (error: PlatformError) =>
  new CommandFailed({
    message: Predicate.isTagged(error.reason, "NotFound")
      ? `${command} is not installed or not on PATH`
      : `Could not run ${command}: ${error.message}`,
  });

/** SIGTERM first so a command can stop its own children; SIGKILL if it is still there after this. */
export const STOP_GRACE = "3 seconds";

const encoder = new TextEncoder();

/**
 * Variables a command doesn't inherit from the app. The Codex desktop app sets
 * CODEX_APP_SERVER_USE_LOCAL_DAEMON for every app the user opens, and with it set to anything,
 * `codex mcp` refuses to run.
 */
export const UNINHERITED = {
  CODEX_APP_SERVER_USE_LOCAL_DAEMON: undefined,
} satisfies Readonly<Record<string, undefined>>;

const stdinOf = (stdin: RunOptions["stdin"]) => {
  if (stdin === undefined) return "ignore";

  return Predicate.isString(stdin) ? Stream.make(encoder.encode(stdin)) : stdin;
};

export function commandOptions(options: RunOptions): ChildProcess.CommandOptions {
  return {
    cwd: options.cwd,
    stdin: stdinOf(options.stdin),
    env: { ...UNINHERITED, ...options.env },
    extendEnv: options.extendEnv ?? true,
    forceKillAfter: options.forceKillAfter,
  };
}

/** Run a command to completion and collect its output, whatever its exit code. */
export const run = Effect.fn("process.run")(function* (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(command, args, commandOptions(options)),
      );

      const [stdout, stderr, code] = yield* Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );

      const result: CommandResult = { code, stdout, stderr };

      return result;
    }),
  ).pipe(Effect.mapError(spawnFailure(command)));
});

/** The last few lines of a failed command's stderr, enough to say what went wrong. */
export function tail(text: string, lines = 6): string {
  return text.trim().split("\n").slice(-lines).join("\n");
}

/** Run a command and fail with its stderr unless it exits 0. Resolves to stdout. */
export const runChecked = Effect.fn("process.runChecked")(function* (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {},
) {
  const result = yield* run(command, args, options);

  if (result.code !== 0) {
    const detail = tail(result.stderr);

    return yield* new CommandFailed({
      message: `${command} exited with code ${result.code}${detail === "" ? "" : `: ${detail}`}`,
    });
  }

  return result.stdout;
});

/** Whether process `pid` is still there. Signal 0 checks without sending anything. */
export const processAlive = (pid: number) =>
  Effect.try(() => process.kill(pid, 0)).pipe(
    Effect.match({
      onSuccess: () => true,
      // Someone else's process is still a live one.
      onFailure: ({ cause }) =>
        cause instanceof Error && Predicate.hasProperty(cause, "code") && cause.code === "EPERM",
    }),
  );
