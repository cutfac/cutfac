// Measures agent composition saves from the MCP tool to the board's paint measures.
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
  Queue,
  Ref,
  Schema,
  Stream,
  type Cause,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { Socket } from "effect/socket";

import { FrameRange, LiveComposition, timeline } from "../src/core/composition.ts";
import { connect } from "./composition-cdp.ts";

const USAGE =
  "Usage: bun tools/composition-agent.ts <workspaceRoot> <itemId> [n=20] [--port 9222] [--wait ms=800] [--out file.csv] [--no-browser]";

class AgentError extends Schema.TaggedError<AgentError>()("AgentError", {
  message: Schema.String,
}) {}

const failure = (message: string) => new AgentError({ message }),
  usage = (message: string) => failure(`${message}\n${USAGE}`),
  labeled = (label: string) => (cause: { readonly message: string }) =>
    failure(`${label}: ${cause.message}`),
  required = <A>(value: A | undefined, message: string): Effect.Effect<A, AgentError> =>
    value === undefined ? Effect.fail(failure(message)) : Effect.succeed(value),
  integer = (minimum: number, maximum?: number) =>
    Schema.decodeUnknownEffect(
      Schema.FiniteFromString.check(
        Schema.isInt(),
        maximum === undefined
          ? Schema.isGreaterThanOrEqualTo(minimum)
          : Schema.isBetween({ minimum, maximum }),
      ),
    );

type ParsedArgs = {
  readonly root: string;
  readonly id: string;
  readonly count: number;
  readonly port: number;
  readonly wait: number;
  readonly out: string | undefined;
  readonly browser: boolean;
};

const parseArgv = Effect.fnUntraced(function* (
  argv: ReadonlyArray<string>,
): Effect.fn.Return<ParsedArgs, AgentError> {
  const flags = new Map<string, string>(),
    positional: Array<string> = [];

  let browser = true;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";

    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }

    if (arg === "--no-browser") {
      browser = false;
      continue;
    }

    if (arg !== "--port" && arg !== "--out" && arg !== "--wait")
      return yield* usage(`Unknown option ${arg}`);

    const next = yield* required(argv[index + 1], `${arg} needs a value`);
    flags.set(arg, next);
    index += 1;
  }

  const [root, id, rawCount, ...rest] = positional;

  if (root === undefined || id === undefined)
    return yield* usage("Missing workspace root or item id");

  if (rest.length > 0) return yield* usage("Too many arguments");

  const rawPort = flags.get("--port"),
    rawWait = flags.get("--wait"),
    out = flags.get("--out"),
    port =
      rawPort === undefined
        ? 9222
        : yield* integer(
            1,
            65535,
          )(rawPort).pipe(Effect.mapError(() => usage(`Bad --port ${rawPort}`))),
    wait =
      rawWait === undefined
        ? 800
        : yield* integer(0)(rawWait).pipe(Effect.mapError(() => usage(`Bad --wait ${rawWait}`))),
    count =
      rawCount === undefined
        ? 20
        : yield* integer(1)(rawCount).pipe(Effect.mapError(() => usage(`Bad count ${rawCount}`)));

  return { root, id, count, port, wait, out, browser };
});

const RpcResponse = Schema.Struct({
  id: Schema.optional(Schema.Finite),
  result: Schema.optional(Schema.Json),
  error: Schema.optional(Schema.Struct({ message: Schema.String })),
});

type RpcResponse = typeof RpcResponse.Type;

const decodeLine = Schema.decodeUnknownEffect(Schema.fromJsonString(RpcResponse));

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

const PageMeasures = Schema.Struct({
  timeOrigin: Schema.Finite,
  measures: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      startTime: Schema.Finite,
      duration: Schema.Finite,
      kind: Schema.String,
    }),
  ),
});

type PageMeasures = typeof PageMeasures.Type;

const encoder = new TextEncoder();

const launch = Effect.fnUntraced(function* (root: string, cli: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const lines = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const pending = yield* Ref.make(HashMap.empty<number, Deferred.Deferred<RpcResponse>>());
  const lastId = yield* Ref.make(0);
  const stderr = yield* Ref.make("");
  const exited = yield* Deferred.make<number>();

  const handle = yield* spawner
    .spawn(
      ChildProcess.make(process.execPath, [cli, "mcp", "--workspace", root], {
        env: {},
        extendEnv: true,
        stdin: Stream.fromQueue(lines),
      }),
    )
    .pipe(Effect.mapError(labeled("Cannot start MCP server")));

  yield* handle.stderr.pipe(
    Stream.decodeText(),
    Stream.runForEach((chunk) => Ref.update(stderr, (text) => `${text}${chunk}`.slice(-4000))),
    Effect.orDie,
    Effect.forkScoped,
  );

  yield* Effect.forkScoped(
    handle.exitCode.pipe(
      Effect.match({ onFailure: () => 1, onSuccess: Number }),
      Effect.flatMap((code) => Deferred.succeed(exited, code)),
    ),
  );

  const answer = (response: RpcResponse) =>
    Effect.gen(function* () {
      const waiting = HashMap.get(yield* Ref.get(pending), response.id ?? -1);

      if (Option.isSome(waiting)) yield* Deferred.succeed(waiting.value, response);
    });

  yield* handle.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((line) => line.trim() !== ""),
    Stream.mapEffect((line) => decodeLine(line)),
    Stream.runForEach(answer),
    Effect.orDie,
    Effect.forkScoped,
  );

  const send = (message: {
    readonly id?: number;
    readonly method: string;
    readonly params?: Schema.JsonObject;
  }) => Queue.offer(lines, encoder.encode(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`));

  const exitedError = Effect.gen(function* () {
    const code = yield* Deferred.await(exited);

    const text = (yield* Ref.get(stderr)).trim();

    return yield* failure(`MCP server exited with code ${code}${text === "" ? "" : `: ${text}`}`);
  });

  const request = Effect.fnUntraced(function* <A>(
    method: string,
    params: Schema.JsonObject,
    schema: Schema.Decoder<A>,
  ) {
    const id = yield* Ref.updateAndGet(lastId, (last) => last + 1);
    const answered = yield* Deferred.make<RpcResponse>();

    yield* Ref.update(pending, HashMap.set(id, answered));
    yield* send({ id, method, params });

    const response = yield* Deferred.await(answered).pipe(
      Effect.raceFirst(exitedError),
      Effect.timeoutOrElse({
        duration: "20 seconds",
        orElse: () => Effect.fail(failure(`MCP server did not respond to ${method}`)),
      }),
    );

    if (response.error !== undefined) return yield* failure(response.error.message);

    return yield* Schema.decodeEffect(schema)(response.result).pipe(
      Effect.mapError(labeled(`Cannot decode MCP ${method} result`)),
    );
  });

  const decodeError = labeled("Cannot decode MCP tool result");

  const call = Effect.fnUntraced(function* <A>(
    name: string,
    args: Schema.JsonObject,
    schema: Schema.Decoder<A>,
  ) {
    const result = yield* request("tools/call", { name, arguments: args }, ToolResult);

    if (result.isError === true) return yield* failure(result.content[0]?.text ?? "null");

    if (result.structuredContent !== undefined)
      return yield* Schema.decodeEffect(schema)(result.structuredContent).pipe(
        Effect.mapError(decodeError),
      );

    return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(
      result.content[0]?.text ?? "null",
    ).pipe(Effect.mapError(decodeError));
  });

  yield* request(
    "initialize",
    {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "composition-agent", version: "0" },
    },
    Schema.Struct({ protocolVersion: Schema.String }),
  );

  yield* send({ method: "notifications/initialized" });

  return call;
});

interface Row {
  readonly index: number;
  readonly saveMs: number;
  readonly sseToFirstMs?: number;
  readonly saveToFirstMs?: number;
  readonly saveToExactMs?: number;
  readonly kind?: string;
}

const fixed = (value: number) => value.toFixed(2);

function summarize(name: string, values: ReadonlyArray<number>) {
  const sorted = values.toSorted((left, right) => left - right),
    at = (percent: number) => {
      if (sorted.length === 0) return "";
      const rank = Math.max(1, Math.ceil((percent / 100) * sorted.length));

      return fixed(sorted[rank - 1] ?? 0);
    },
    max = sorted.length === 0 ? "" : fixed(sorted.at(-1) ?? 0);

  return [name, String(sorted.length), at(50), at(95), max].join(",");
}

const run = Effect.fn("compositionAgent.run")(function* (args: ParsedArgs) {
  const path = yield* Path.Path;
  const root = path.resolve(args.root);
  const cli = path.resolve(import.meta.dir, "../src/cli.ts");

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const call = yield* launch(root, cli);
      const initial = yield* call("compose", { id: args.id }, ComposeResult);

      const composition = yield* required(
        initial.composition,
        `Item ${args.id} has no composition. Save or open a film first.`,
      );

      const shots = timeline(composition.film);

      const shot = shots.find((candidate) =>
        candidate.scene.layers.some((layer) => layer.kind === "box"),
      );

      const layer = shot?.scene.layers.find((candidate) => candidate.kind === "box");

      if (shot === undefined || layer === undefined)
        return yield* failure("No box layer found in the composition.");

      const sceneId = shot.scene.id,
        layerId = layer.id,
        range: FrameRange = { from: shot.from, until: shot.until },
        page = args.browser ? yield* connect(args.port) : undefined;

      if (page !== undefined)
        yield* page.evaluate("performance.clearMeasures();").pipe(Effect.asVoid);

      const saves: Array<{ index: number; requestStart: number; responseAt: number }> = [],
        saveTimes: Array<number> = [],
        firstTimes: Array<number> = [],
        toFirstTimes: Array<number> = [],
        toExactTimes: Array<number> = [];

      let revision = composition.revision;

      for (let index = 0; index < args.count; index++) {
        const requestStart = yield* Clock.currentTimeMillis;

        const result = yield* call(
          "compose",
          {
            id: args.id,
            revision,
            command: {
              kind: "move",
              sceneId,
              layerId,
              range,
              dx: 0,
              dy: index % 2 === 0 ? 12 : -12,
            },
          },
          ComposeResult,
        );

        const responseAt = yield* Clock.currentTimeMillis;

        const updated = yield* required(result.updated, "compose returned no updated revision.");

        revision = updated.revision;
        saves.push({ index, requestStart, responseAt });
        saveTimes.push(responseAt - requestStart);
        yield* Effect.sleep(Duration.millis(args.wait));
      }

      let pageMeasures: PageMeasures | undefined;

      if (page !== undefined) {
        const text = yield* required(
          yield* page.evaluate(
            `JSON.stringify({ timeOrigin: performance.timeOrigin, measures: performance.getEntriesByType("measure").filter((entry) => entry.name === "cutfac:agent:first" || entry.name === "cutfac:agent:exact").map((entry) => ({ name: entry.name, startTime: entry.startTime, duration: entry.duration, kind: entry.detail?.kind ?? "" })) })`,
          ),
          "The page returned no paint measures.",
        );

        pageMeasures = yield* Schema.decodeEffect(Schema.fromJsonString(PageMeasures))(text).pipe(
          Effect.mapError(labeled("Cannot decode paint measures")),
        );
      }

      const timeOrigin = pageMeasures?.timeOrigin ?? 0,
        measures = pageMeasures?.measures ?? [],
        firsts = measures
          .filter((measure) => measure.name === "cutfac:agent:first")
          .toSorted((left, right) => left.startTime - right.startTime),
        exacts = measures.filter((measure) => measure.name === "cutfac:agent:exact"),
        rows: Array<Row> = [];

      let unpaired = 0,
        missingExact = 0;

      for (const save of saves) {
        const nextStart = saves[save.index + 1]?.requestStart,
          first = firsts.find((measure) => {
            const start = timeOrigin + measure.startTime;

            return start >= save.requestStart && (nextStart === undefined || start < nextStart);
          });

        if (first === undefined) {
          unpaired += 1;
          rows.push({ index: save.index, saveMs: save.responseAt - save.requestStart });
          continue;
        }

        const exact = exacts.find((measure) => measure.startTime === first.startTime),
          firstPaint = timeOrigin + first.startTime + first.duration,
          exactPaint =
            exact === undefined ? undefined : timeOrigin + exact.startTime + exact.duration;

        if (exactPaint === undefined) missingExact += 1;
        firstTimes.push(first.duration);
        toFirstTimes.push(firstPaint - save.responseAt);

        if (exactPaint !== undefined) toExactTimes.push(exactPaint - save.responseAt);

        rows.push({
          index: save.index,
          saveMs: save.responseAt - save.requestStart,
          sseToFirstMs: first.duration,
          saveToFirstMs: firstPaint - save.responseAt,
          ...(exactPaint !== undefined && { saveToExactMs: exactPaint - save.responseAt }),
          kind: first.kind,
        });
      }

      const csv = [
        "i,saveMs,sseToFirstMs,saveToFirstMs,saveToExactMs,kind",
        ...rows.map((row) =>
          [
            String(row.index),
            fixed(row.saveMs),
            row.sseToFirstMs === undefined ? "" : fixed(row.sseToFirstMs),
            row.saveToFirstMs === undefined ? "" : fixed(row.saveToFirstMs),
            row.saveToExactMs === undefined ? "" : fixed(row.saveToExactMs),
            row.kind ?? "",
          ].join(","),
        ),
      ].join("\n");

      if (args.out === undefined) {
        yield* Console.log(csv);
      } else {
        const fs = yield* FileSystem.FileSystem;
        yield* fs
          .writeFileString(args.out, `${csv}\n`)
          .pipe(Effect.mapError(labeled(`Cannot write ${args.out}`)));
      }

      const summary = [
        "metric,n,p50,p95,max",
        summarize("saveMs", saveTimes),
        summarize("sseToFirstMs", firstTimes),
        summarize("saveToFirstMs", toFirstTimes),
        summarize("saveToExactMs", toExactTimes),
      ];

      yield* Console.error(summary.join("\n"));
      yield* Console.error(`unpaired saves: ${unpaired} of ${saves.length}`);

      if (missingExact > 0) yield* Console.error(`saves without exact paint: ${missingExact}`);
    }),
  );
});

BunRuntime.runMain(
  Effect.gen(function* () {
    yield* run(yield* parseArgv(Bun.argv.slice(2)));
  }).pipe(
    Effect.catchTag(["AgentError", "CdpError"], (error) =>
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
