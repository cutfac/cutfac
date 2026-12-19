// Measures MCP compose response -> board SSE `composition` event latency.
// Usage: bun tools/sse-latency.ts <workspaceRoot> [n=30] [--id 여름-일기] [--wait 600] [--fresh] [--allow-existing]
// @effect-diagnostics strictEffectProvide:off
import { BunRuntime, BunServices } from "@effect/platform-bun";
import {
  Clock,
  Console,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Predicate,
  Queue,
  Ref,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { Sse } from "effect/encoding";
import { FetchHttpClient, HttpClient } from "effect/http";

import { FrameRange, timeline } from "../src/core/composition.ts";
import { isWorkspaceRoot } from "../src/core/workspaceRoot.ts";
import {
  attempt,
  failure,
  labeled,
  parseArgv,
  required,
  usage,
  type Args,
} from "./sse-latency-args.ts";
import { launchMcp } from "./sse-latency-mcp.ts";
import { freePort, monitorProcess, spawnChild } from "./sse-latency-process.ts";

type Received = { readonly revision: string; readonly at: number };

const fixed = (value: number) => value.toFixed(2);

const nowMs = Effect.map(Clock.currentTimeNanos, (nanos) => Number(nanos) / 1_000_000);

function summarize(values: ReadonlyArray<number>) {
  const sorted = values.toSorted((left, right) => left - right);
  const at = (percent: number) =>
    sorted.length === 0
      ? NaN
      : (sorted[Math.max(1, Math.ceil((percent / 100) * sorted.length)) - 1] ?? NaN);

  return { n: sorted.length, p50: at(50), p95: at(95), max: sorted.at(-1) ?? NaN };
}

const summaryLine = (name: string, stats: ReturnType<typeof summarize>) =>
  [name, String(stats.n), fixed(stats.p50), fixed(stats.p95), fixed(stats.max)].join(",");

const decodeCompositionEvent = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ revision: Schema.String })),
);

const run = Effect.fn("sseLatency.run")(function* (args: Args) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const client = yield* HttpClient.HttpClient;
  const cli = path.resolve(import.meta.dir, "../src/cli.ts");
  const demo = path.resolve(import.meta.dir, "composition-demo.ts");

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const temp = yield* attempt("Cannot create temp folder")(
        fs.makeTempDirectoryScoped({ prefix: "cutfac-sse-latency-" }),
      );
      const env = {
        PATH: process.env.PATH ?? "",
        TMPDIR: process.env.TMPDIR ?? temp,
        LANG: process.env.LANG ?? "en_US.UTF-8",
        HOME: temp,
        CLAUDE_CONFIG_DIR: temp,
        CODEX_HOME: temp,
        XDG_CONFIG_HOME: temp,
        CUTFAC_DESKTOP_DATA: temp,
        CUTFAC_LOG_DIR: temp,
      } satisfies Record<string, string>;
      const requested = path.resolve(args.root);
      const workspace = yield* isWorkspaceRoot(requested);

      if (workspace && args.fresh) return yield* usage(`${requested} is already a workspace`);

      if (workspace && !args.allow)
        return yield* usage(`${requested} needs --allow-existing or a new folder`);

      if (!workspace) {
        const entries = yield* Effect.catch(fs.readDirectory(requested), (error) =>
          Predicate.isTagged(error.reason, "NotFound")
            ? Effect.succeed([])
            : Effect.fail(labeled(`Cannot read ${requested}`)(error)),
        );

        if (entries.length > 0)
          return yield* usage(`${requested} is not empty; choose a missing or empty folder`);

        yield* attempt(`Cannot create ${requested}`)(
          fs.makeDirectory(path.dirname(requested), { recursive: true }),
        );

        const demoHandle = yield* spawnChild(
          [demo, requested, "--drafts"],
          { env, stdin: "ignore", stdout: "ignore", stderr: "inherit" },
          "Cannot start composition-demo",
        );

        const code = yield* demoHandle.exitCode.pipe(
          Effect.match({ onFailure: () => 1, onSuccess: Number }),
        );

        if (code !== 0) return yield* failure(`composition-demo exited with code ${code}`);
      }

      const port = freePort();
      const serverHandle = yield* spawnChild(
        [cli, "serve", "--workspace", requested, "--port", String(port), "--host", "127.0.0.1"],
        { env, stdin: "ignore", stdout: "ignore", stderr: "ignore" },
        "Cannot start board server",
      );
      const base = `http://127.0.0.1:${port}`;
      const exitFailure = yield* monitorProcess(serverHandle, "Board server");

      yield* client.get(`${base}/api/health`).pipe(
        Effect.filterOrFail(
          (response) => response.status === 200,
          () => failure("x"),
        ),
        Effect.retry({ schedule: Schedule.spaced(Duration.millis(100)), times: 199 }),
        Effect.mapError(() => failure(`${base}/api/health never answered`)),
        Effect.raceFirst(exitFailure()),
      );

      const sseResponse = yield* client
        .get(`${base}/api/events?id=${encodeURIComponent(args.id)}`)
        .pipe(Effect.mapError(labeled("Cannot subscribe to SSE")), Effect.raceFirst(exitFailure()));

      if (sseResponse.status < 200 || sseResponse.status >= 300)
        return yield* failure(`SSE subscription failed: ${sseResponse.status}`);

      const events = yield* Queue.unbounded<Received | null>();

      const accept = Effect.fnUntraced(function* (event: Sse.Event) {
        if (event.event !== "composition") return;

        const decoded = yield* decodeCompositionEvent(event.data).pipe(Effect.option);

        if (Option.isNone(decoded)) return;

        yield* Queue.offer(events, {
          revision: decoded.value.revision,
          at: yield* nowMs,
        });
      });

      yield* Effect.forkScoped(
        sseResponse.stream.pipe(
          Stream.decodeText(),
          Stream.pipeThroughChannel(Sse.decode()),
          Stream.runForEach(accept),
          Effect.ignoreCause,
          Effect.ensuring(Queue.offer(events, null)),
        ),
      );

      yield* Effect.sleep(Duration.millis(200));

      const call = yield* launchMcp(requested, cli, { ...env, CUTFAC_SSE_ROLE: "mcp" });
      const initial = yield* call({ id: args.id });
      const composition = yield* required(initial.composition, "No composition");
      const shot = timeline(composition.film).find((s) =>
        s.scene.layers.some((l) => l.kind === "box"),
      );
      const layer = shot?.scene.layers.find((candidate) => candidate.kind === "box");

      if (shot === undefined || layer === undefined)
        return yield* failure("No box layer found in the composition.");

      const sceneId = shot.scene.id;
      const layerId = layer.id;
      const range: FrameRange = { from: shot.from, until: shot.until };
      const rows: Array<[number, number, number, boolean]> = [];
      const unpaired = yield* Ref.make(0);

      let revision = composition.revision;

      const waitFor = Effect.fnUntraced(function* (w: string, s: number) {
        const found = yield* Stream.fromQueue(events).pipe(
          Stream.filter((e) => e === null || (e.revision === w && e.at >= s)),
          Stream.runHead,
          Effect.timeoutOrElse({
            duration: "5 seconds",
            orElse: () => Effect.fail(failure(`Timed out waiting for ${w.slice(0, 8)}`)),
          }),
        );

        if (Option.isNone(found) || found.value === null)
          return yield* failure("SSE stream closed before the composition event");

        return found.value;
      });

      for (let i = 0; i < args.n; i++) {
        const requestStart = yield* nowMs;
        const result = yield* call({
          id: args.id,
          revision,
          command: { kind: "move", sceneId, layerId, range, dx: 0, dy: i % 2 === 0 ? 12 : -12 },
        });
        const responseAt = yield* nowMs;
        const updated = yield* required(result.updated, "compose returned no updated revision.");

        revision = updated.revision;

        const event = yield* waitFor(revision, requestStart).pipe(
          Effect.tapError((error) =>
            Ref.update(unpaired, (n) => n + 1).pipe(Effect.andThen(Console.error(error.message))),
          ),
          Effect.option,
          Effect.raceFirst(exitFailure()),
        );

        if (Option.isSome(event))
          rows.push([i, responseAt - requestStart, event.value.at - responseAt, i === 0]);

        yield* Effect.sleep(Duration.millis(args.wait));
      }

      const warm = rows.filter((row) => !row[3]);
      const save = summarize(warm.map((row) => row[1]));
      const toSse = summarize(warm.map((row) => row[2]));
      const unpairedCount = yield* Ref.get(unpaired);
      const summary = [
        "metric,n,p50,p95,max",
        summaryLine("saveMs", save),
        summaryLine("responseToSseMs", toSse),
        `unpaired saves: ${unpairedCount} of ${args.n}`,
      ];
      const raw = [
        "i,saveMs,responseToSseMs,cold",
        ...rows.map((r) => [String(r[0]), fixed(r[1]), fixed(r[2]), String(r[3])].join(",")),
      ];

      yield* Console.log(summary.join("\n"));
      yield* Console.log(raw.join("\n"));
    }),
  );
});

BunRuntime.runMain(
  Effect.gen(function* () {
    yield* run(yield* parseArgv(Bun.argv.slice(2)));
  }).pipe(
    Effect.catchTag("SseLatencyError", (error) =>
      Effect.andThen(Console.error(error.message), Effect.fail(error)),
    ),
    Effect.provide([BunServices.layer, FetchHttpClient.layer]),
  ),
  { disableErrorReporting: true },
);
