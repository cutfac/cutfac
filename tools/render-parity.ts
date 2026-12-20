// Measures preview/export parity and playback alignment for the composition renderer.
// @effect-diagnostics strictEffectProvide:off
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, FileSystem, Path } from "effect";
import { FetchHttpClient } from "effect/http";
import { Socket } from "effect/socket";

import { Workspace } from "../src/core/workspace.ts";
import { initWorkspace } from "../src/core/workspaceRoot.ts";
import { openParityBrowser } from "./render-parity-browser.ts";
import { runCase } from "./render-parity-case.ts";
import { CASES, type ParityCase } from "./render-parity-cases.ts";
import { failure } from "./render-parity-error.ts";
import {
  audioCsv,
  framesCsv,
  playbackCsv,
  summaryMd,
  type PlaybackCheck,
} from "./render-parity-report.ts";
import { startServices } from "./render-parity-server.ts";

const USAGE =
  "Usage: bun tools/render-parity.ts <new empty folder> [--case <name>]... [--strict] [--playback strict|report] [--no-browser] [--keep]";

interface Args {
  readonly root: string;
  readonly cases: ReadonlyArray<ParityCase>;
  readonly strict: boolean;
  readonly playback: PlaybackCheck;
  readonly noBrowser: boolean;
  readonly keep: boolean;
}

const parsePlayback = (value: string | undefined): PlaybackCheck | undefined =>
  value === "strict" || value === "report" ? value : undefined;

const parseArgs = Effect.fn("renderParity.args")(function* (argv: ReadonlyArray<string>) {
  const positional: string[] = [];
  const names: string[] = [];
  let strict = false;
  let playback: PlaybackCheck = "strict";
  let noBrowser = false;
  let keep = false;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";

    if (arg === "--case") {
      const value = argv[index + 1];

      if (value === undefined) return yield* failure(`--case needs a value\n${USAGE}`);
      names.push(value);
      index++;
    } else if (arg === "--playback") {
      const value = parsePlayback(argv[index + 1]);

      if (value === undefined)
        return yield* failure(`--playback must be strict or report\n${USAGE}`);
      playback = value;
      index++;
    } else if (arg === "--strict") strict = true;
    else if (arg === "--no-browser") noBrowser = true;
    else if (arg === "--keep") keep = true;
    else if (arg.startsWith("--")) return yield* failure(`Unknown option ${arg}\n${USAGE}`);
    else positional.push(arg);
  }

  const [folder, ...rest] = positional;

  if (folder === undefined || rest.length > 0)
    return yield* failure(`Missing or extra arguments\n${USAGE}`);

  const cases: ParityCase[] = [];

  for (const name of names.length === 0 ? CASES.map((entry) => entry.name) : names) {
    const found = CASES.find((entry) => entry.name === name);

    if (found === undefined)
      return yield* failure(
        `Unknown case ${name}. Choose ${CASES.map((entry) => entry.name).join(", ")}`,
      );

    if (!cases.includes(found)) cases.push(found);
  }

  return { root: folder, cases, strict, playback, noBrowser, keep } satisfies Args;
});

const execute = Effect.gen(function* () {
  const args = yield* parseArgs(Bun.argv.slice(2));
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(args.root);

  if (yield* fs.exists(root)) {
    const info = yield* fs.stat(root);

    if (info.type !== "Directory") return yield* failure(`${root} is not a folder.`);

    if ((yield* fs.readDirectory(root)).length > 0)
      return yield* failure(`Choose a new empty folder; ${root} is not empty.`);
  }

  if (!(yield* initWorkspace(root, { name: "Cutfac • Render parity" })))
    return yield* failure(`Could not start a new workspace in ${root}.`);

  const resultsDir = path.join(root, "results");
  const rawDir = args.keep ? path.join(resultsDir, "raw") : path.join(root, ".parity-tmp");

  yield* fs.makeDirectory(path.join(resultsDir, "diffs"), { recursive: true });
  yield* fs.remove(path.join(root, ".parity-tmp"), { recursive: true, force: true });
  yield* fs.makeDirectory(rawDir, { recursive: true });

  const repo = path.resolve(import.meta.dir, "..");

  const results = yield* Effect.scoped(
    Effect.gen(function* () {
      let pageUrl = "";

      if (!args.noBrowser) pageUrl = yield* startServices(root, repo);

      return yield* Effect.forEach(
        args.cases,
        (spec) =>
          Effect.scoped(
            Effect.gen(function* () {
              const browser = args.noBrowser
                ? undefined
                : yield* openParityBrowser(pageUrl).pipe(
                    Effect.mapError((error) => failure(`Browser harness: ${error.message}`)),
                  );

              return yield* runCase(spec, browser, rawDir, resultsDir).pipe(
                Effect.mapError((error) => failure(`${spec.name}: ${error.message}`)),
              );
            }),
          ),
        { concurrency: 1 },
      ).pipe(Effect.provide(Workspace.layer(root)));
    }),
  );

  const summary = summaryMd(results, args.strict, args.noBrowser, args.playback);

  yield* fs.writeFileString(path.join(resultsDir, "frames.csv"), framesCsv(results));
  yield* fs.writeFileString(path.join(resultsDir, "playback.csv"), playbackCsv(results));
  yield* fs.writeFileString(path.join(resultsDir, "audio.csv"), audioCsv(results));
  yield* fs.writeFileString(path.join(resultsDir, "summary.md"), summary.markdown);

  if (!args.keep)
    yield* fs.remove(path.join(root, ".parity-tmp"), { recursive: true, force: true });

  yield* Console.log(summary.markdown);
  yield* Console.log(`Results: ${resultsDir}`);

  if (args.strict && summary.failures > 0)
    return yield* failure(`Strict threshold failure: ${summary.failures} failing checks`);
});

BunRuntime.runMain(
  execute.pipe(
    Effect.catchTag("ParityError", (error) =>
      Effect.andThen(Console.error(error.message), Effect.fail(error)),
    ),
    Effect.provide([
      BunServices.layer,
      FetchHttpClient.layer,
      Socket.layerWebSocketConstructorGlobal,
    ]),
  ),
  { disableErrorReporting: true },
);
