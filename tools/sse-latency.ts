// Measures MCP compose response -> board SSE `composition` event latency.
// Usage: bun tools/sse-latency.ts <workspaceRoot> [n=30] [--id 여름-일기] [--wait 600] [--fresh] [--allow-existing]
// @effect-diagnostics strictEffectProvide:off
import { BunRuntime, BunServices } from "@effect/platform-bun";
import {
  Clock,
  Console,
  Deferred,
  Duration,
  Effect,
  FileSystem,
  HashMap,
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
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { FrameRange, LiveComposition, timeline } from "../src/core/composition.ts";
import { isWorkspaceRoot } from "../src/core/workspaceRoot.ts";

const USAGE =
  "Usage: bun tools/sse-latency.ts <workspaceRoot> [n=30] [--id 여름-일기] [--wait 600] [--fresh] [--allow-existing]";

class SseLatencyError extends Schema.TaggedError<SseLatencyError>()("SseLatencyError", {
  message: Schema.String,
}) {}

const failure = (message: string) => new SseLatencyError({ message }),
  usage = (message: string) => failure(`${message}\n${USAGE}`),
  labeled = (label: string) => (cause: { readonly message: string }) =>
    failure(`${label}: ${cause.message}`),
  attempt =
    (label: string) =>
    <A, E extends { readonly message: string }, R = never>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.mapError(labeled(label))),
  required = <A>(value: A | undefined, message: string): Effect.Effect<A, SseLatencyError> =>
    value === undefined ? Effect.fail(failure(message)) : Effect.succeed(value),
  integer = (minimum: number, maximum: number) =>
    Schema.decodeUnknownEffect(
      Schema.FiniteFromString.check(Schema.isInt(), Schema.isBetween({ minimum, maximum })),
    );

type Args = { root: string; id: string; n: number; wait: number; fresh: boolean; allow: boolean };

const parseArgv = Effect.fnUntraced(function* (
  argv: ReadonlyArray<string>,
): Effect.fn.Return<Args, SseLatencyError> {
  let fresh = false,
    allow = false;

  const flags = new Map<string, string>(),
    positional: Array<string> = [];

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";

    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }

    if (arg === "--fresh") {
      fresh = true;
      continue;
    }

    if (arg === "--allow-existing") {
      allow = true;
      continue;
    }

    if (arg !== "--id" && arg !== "--wait" && arg !== "--n")
      return yield* usage(`Unknown option ${arg}`);

    flags.set(arg, yield* required(argv[index + 1], `${arg} needs a value`));
    index += 1;
  }

  const [rawRoot, rawCount, ...rest] = positional;

  if (rawRoot === undefined || rawRoot === "") return yield* usage("Missing workspace root");

  if (rest.length > 0) return yield* usage("Too many arguments");

  if (fresh && allow) return yield* usage("Choose either --fresh or --allow-existing");

  const rawN = flags.get("--n"),
    rawWait = flags.get("--wait"),
    id = flags.get("--id") ?? "여름-일기";

  if (rawCount !== undefined && rawN !== undefined)
    return yield* usage("Pass n either positionally or with --n, not both");

  if (id === "") return yield* usage("Bad --id");

  const bounded = (min: number, max: number, raw: string, message: string) =>
    integer(min, max)(raw).pipe(Effect.mapError(() => usage(message)));

  const n =
      rawCount === undefined && rawN === undefined
        ? 30
        : yield* bounded(1, 10000, rawCount ?? rawN ?? "", "Bad n (integer 1-10000)"),
    wait =
      rawWait === undefined
        ? 600
        : yield* bounded(0, 600000, rawWait, `Bad --wait ${rawWait} (integer 0-600000)`);

  return { root: rawRoot, id, n, wait, fresh, allow };
});

const freePort = () => {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  probe.stop(true);

  return probe.port;
};

const spawnChild = Effect.fnUntraced(function* (
  args: ReadonlyArray<string>,
  options: ChildProcess.CommandOptions,
  label: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  return yield* attempt(label)(
    spawner.spawn(
      ChildProcess.make(process.execPath, args, {
        extendEnv: false,
        forceKillAfter: "1 second",
        ...options,
      }),
    ),
  );
});

const RpcResponse = Schema.Struct({
  id: Schema.optional(Schema.Finite),
  result: Schema.optional(Schema.Json),
  error: Schema.optional(Schema.Struct({ message: Schema.String })),
});

type RpcResponse = typeof RpcResponse.Type;

const decodeLine = Schema.decodeUnknownEffect(Schema.fromJsonString(RpcResponse));

const encoder = new TextEncoder();

const ToolResult = Schema.Struct({
  isError: Schema.optional(Schema.Boolean),
  structuredContent: Schema.optional(Schema.Json),
  content: Schema.Array(
    Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }),
  ),
});

const ComposeResult = Schema.Struct({
  composition: Schema.optional(LiveComposition),
  updated: Schema.optional(
    Schema.Struct({ revision: Schema.String, changes: Schema.Array(FrameRange) }),
  ),
});

const monitorProcess = Effect.fnUntraced(function* (
  handle: ChildProcessSpawner.ChildProcessHandle,
  label: string,
) {
  const exited = yield* Deferred.make<number>();

  yield* Effect.forkScoped(
    handle.exitCode.pipe(
      Effect.match({ onFailure: () => 1, onSuccess: Number }),
      Effect.flatMap((code) => Deferred.succeed(exited, code)),
    ),
  );

  return () =>
    Deferred.await(exited).pipe(
      Effect.flatMap((code) => failure(`${label} exited with code ${code}`)),
    );
});

const launchMcp = Effect.fnUntraced(function* (
  root: string,
  cli: string,
  env: Record<string, string>,
) {
  const lines = yield* Queue.unbounded<Uint8Array>(),
    pending = yield* Ref.make(HashMap.empty<number, Deferred.Deferred<RpcResponse>>()),
    lastId = yield* Ref.make(0),
    handle = yield* spawnChild(
      [cli, "mcp", "--workspace", root],
      { env, stdin: Stream.fromQueue(lines), stderr: "ignore" },
      "Cannot start MCP server",
    ),
    exitedError = yield* monitorProcess(handle, "MCP server");

  yield* handle.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((line) => line.trim() !== ""),
    Stream.mapEffect((line) => decodeLine(line)),
    Stream.runForEach((response) =>
      Ref.get(pending).pipe(
        Effect.flatMap((active) => {
          const waiting = HashMap.get(active, response.id ?? -1);

          return Option.isSome(waiting) ? Deferred.succeed(waiting.value, response) : Effect.void;
        }),
      ),
    ),
    Effect.orDie,
    Effect.forkScoped,
  );

  const send = (message: Schema.JsonObject) =>
      Queue.offer(lines, encoder.encode(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)),
    rpc = Effect.fnUntraced(function* (method: string, params: Schema.JsonObject) {
      const id = yield* Ref.updateAndGet(lastId, (last) => last + 1),
        answered = yield* Deferred.make<RpcResponse>();

      yield* Ref.update(pending, HashMap.set(id, answered));
      yield* send({ id, method, params });

      const response = yield* Deferred.await(answered).pipe(
        Effect.raceFirst(exitedError()),
        Effect.timeoutOrElse({
          duration: "20 seconds",
          orElse: () => Effect.fail(failure(`MCP server did not respond to ${method}`)),
        }),
      );

      if (response.error !== undefined) return yield* failure(response.error.message);

      return response.result;
    }),
    decodeError = labeled("Cannot decode MCP result"),
    decode = <A>(schema: Schema.Decoder<A>, input: Schema.Json | undefined) =>
      Schema.decodeEffect(schema)(input).pipe(Effect.mapError(decodeError));

  yield* decode(
    Schema.Struct({ protocolVersion: Schema.String }),
    yield* rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "sse-latency", version: "0" },
    }),
  );
  yield* send({ method: "notifications/initialized" });

  return Effect.fnUntraced(function* (args: Schema.JsonObject) {
    const result = yield* decode(
      ToolResult,
      yield* rpc("tools/call", { name: "compose", arguments: args }),
    );

    if (result.isError === true) return yield* failure(result.content[0]?.text ?? "null");

    if (result.structuredContent !== undefined)
      return yield* decode(ComposeResult, result.structuredContent);

    return yield* Schema.decodeEffect(Schema.fromJsonString(ComposeResult))(
      result.content[0]?.text ?? "null",
    ).pipe(Effect.mapError(decodeError));
  });
});

type Received = { readonly revision: string; readonly at: number };

const fixed = (value: number) => value.toFixed(2);

const nowMs = Effect.map(Clock.currentTimeNanos, (nanos) => Number(nanos) / 1_000_000);

function summarize(values: ReadonlyArray<number>) {
  const sorted = values.toSorted((left, right) => left - right),
    at = (percent: number) =>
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
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path,
    client = yield* HttpClient.HttpClient,
    cli = path.resolve(import.meta.dir, "../src/cli.ts"),
    demo = path.resolve(import.meta.dir, "composition-demo.ts");

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const temp = yield* attempt("Cannot create temp folder")(
          fs.makeTempDirectoryScoped({ prefix: "cutfac-sse-latency-" }),
        ),
        env = {
          PATH: process.env.PATH ?? "",
          TMPDIR: process.env.TMPDIR ?? temp,
          LANG: process.env.LANG ?? "en_US.UTF-8",
          HOME: temp,
          CLAUDE_CONFIG_DIR: temp,
          CODEX_HOME: temp,
          XDG_CONFIG_HOME: temp,
          CUTFAC_DESKTOP_DATA: temp,
          CUTFAC_LOG_DIR: temp,
        } satisfies Record<string, string>,
        requested = path.resolve(args.root),
        workspace = yield* isWorkspaceRoot(requested);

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

      const port = freePort(),
        serverHandle = yield* spawnChild(
          [cli, "serve", "--workspace", requested, "--port", String(port), "--host", "127.0.0.1"],
          { env, stdin: "ignore", stdout: "ignore", stderr: "ignore" },
          "Cannot start board server",
        ),
        base = `http://127.0.0.1:${port}`,
        exitFailure = yield* monitorProcess(serverHandle, "Board server");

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

      const call = yield* launchMcp(requested, cli, { ...env, CUTFAC_SSE_ROLE: "mcp" }),
        initial = yield* call({ id: args.id }),
        composition = yield* required(initial.composition, "No composition"),
        shot = timeline(composition.film).find((s) => s.scene.layers.some((l) => l.kind === "box")),
        layer = shot?.scene.layers.find((candidate) => candidate.kind === "box");

      if (shot === undefined || layer === undefined)
        return yield* failure("No box layer found in the composition.");

      const sceneId = shot.scene.id,
        layerId = layer.id,
        range: FrameRange = { from: shot.from, until: shot.until },
        rows: Array<[number, number, number, boolean]> = [],
        unpaired = yield* Ref.make(0);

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
        const requestStart = yield* nowMs,
          result = yield* call({
            id: args.id,
            revision,
            command: { kind: "move", sceneId, layerId, range, dx: 0, dy: i % 2 === 0 ? 12 : -12 },
          }),
          responseAt = yield* nowMs,
          updated = yield* required(result.updated, "compose returned no updated revision.");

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

      const warm = rows.filter((row) => !row[3]),
        save = summarize(warm.map((row) => row[1])),
        toSse = summarize(warm.map((row) => row[2])),
        unpairedCount = yield* Ref.get(unpaired),
        summary = [
          "metric,n,p50,p95,max",
          summaryLine("saveMs", save),
          summaryLine("responseToSseMs", toSse),
          `unpaired saves: ${unpairedCount} of ${args.n}`,
        ],
        raw = [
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
