import { join } from "node:path";

import {
  type Cause,
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Queue,
  Ref,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { FrameRange, LiveComposition } from "../src/core/composition.ts";
import { type RunToken } from "../src/core/runOwnership.ts";
import { Region } from "../src/core/schema.ts";
import { failure } from "./render-parity-error.ts";
import { digest, id, output, rangeOutput, type Measurement } from "./webgpu-milestone5-fixture.ts";

export const Launch = Schema.Struct({
  command: Schema.NonEmptyString,
  args: Schema.Array(Schema.String),
});

export const cli = (base: string, sourceRoot: string, token?: RunToken): typeof Launch.Type => ({
  command: sourceRoot ? "bun" : join(base, "Resources/bin/cutfac"),
  args: [
    ...(sourceRoot ? [join(sourceRoot, "src/cli.ts")] : []),
    "mcp",
    "--workspace",
    join(base, "workspace"),
    ...(token ? ["--run", JSON.stringify(token)] : []),
  ],
});

const Reply = Schema.fromJsonString(
  Schema.Struct({ id: Schema.optionalKey(Schema.Int), result: Schema.optionalKey(Schema.Json) }),
);

const Tool = Schema.Struct({
  isError: Schema.optionalKey(Schema.Boolean),
  structuredContent: Schema.optionalKey(Schema.Json),
  content: Schema.Array(Schema.Struct({ text: Schema.optionalKey(Schema.String) })),
});

const connect = Effect.fn("milestone5.connect")(function* (
  base: string,
  launch: typeof Launch.Type,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const input = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const replies = yield* Queue.unbounded<Option.Option<typeof Reply.Type>>();
  const next = yield* Ref.make(0);

  const handle = yield* spawner.spawn(
    ChildProcess.make(launch.command, launch.args, {
      cwd: join(base, "workspace"),
      env: { HOME: join(base, "profile"), TMPDIR: base, PATH: join(base, "fixture-bin") },
      extendEnv: false,
      detached: false,
      forceKillAfter: "3 seconds",
      stdin: Stream.fromQueue(input),
      stderr: "ignore",
    }),
  );

  yield* handle.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((line) => line.trim() !== ""),
    Stream.mapEffect((line) => Schema.decodeEffect(Reply)(line)),
    Stream.runForEach((message) =>
      message.id === undefined ? Effect.void : Queue.offer(replies, Option.some(message)),
    ),
    Effect.ignore,
    Effect.ensuring(Queue.offer(replies, Option.none())),
    Effect.forkScoped,
  );

  const send = (method: string, params: Schema.JsonObject, serial?: number) =>
    Queue.offer(
      input,
      new TextEncoder().encode(
        `${JSON.stringify({ jsonrpc: "2.0", id: serial, method, params })}\n`,
      ),
    );

  // Each fixture connection has exactly one outstanding call.
  const request = Effect.fn("milestone5.request")(function* (
    method: string,
    params: Schema.JsonObject,
  ) {
    const serial = yield* Ref.updateAndGet(next, (n) => n + 1);
    yield* send(method, params, serial);

    const reply = yield* Queue.take(replies).pipe(
      Effect.timeoutOrElse({
        duration: "65 seconds",
        orElse: () => Effect.fail(failure("MCP request timed out")),
      }),
    );

    if (Option.isNone(reply) || reply.value.id !== serial || reply.value.result === undefined)
      return yield* failure("No matching stdio MCP result");

    return reply.value.result;
  });

  yield* request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "cutfac-fixture", version: "1" },
  }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Struct({ protocolVersion: Schema.String }))),
  );
  yield* send("notifications/initialized", {});

  const invoke = (name: string, args: Schema.JsonObject) =>
    request("tools/call", { name, arguments: args }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Tool)),
    );

  const call = Effect.fn("milestone5.call")(function* <A>(
    name: string,
    args: Schema.JsonObject,
    schema: Schema.Decoder<A>,
  ) {
    const result = yield* invoke(name, args);

    if (result.isError) return yield* failure(`MCP ${name} rejected a valid request`);

    const value =
      result.structuredContent ??
      (yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Json))(
        result.content[0]?.text ?? "",
      ));

    return yield* Schema.decodeEffect(schema)(value).pipe(
      Effect.mapError(() => failure(`Unexpected MCP ${name} result`)),
    );
  });

  return { invoke, call };
});

export class Mcp extends Context.Service<Mcp, Effect.Success<ReturnType<typeof connect>>>()(
  "cutfac/tools/milestone5/Mcp",
) {
  static readonly layer = (base: string, launch: typeof Launch.Type) =>
    Layer.effect(Mcp, connect(base, launch));
}

const Document = Schema.Struct({
  desktopRender: Schema.optionalKey(Schema.Boolean),
  composition: LiveComposition,
  selections: Schema.Array(
    Schema.Struct({
      feedbackId: Schema.String,
      revision: Schema.optionalKey(Schema.String),
      range: FrameRange,
      scenes: Schema.Array(Schema.String),
      region: Schema.optionalKey(Region),
      layers: Schema.optionalKey(
        Schema.Array(Schema.Struct({ sceneId: Schema.String, layerId: Schema.String })),
      ),
    }),
  ),
});

export const compose = Effect.flatMap(Mcp, (mcp) => mcp.call("compose", { id }, Document));

const Done = Schema.Struct({
  status: Schema.Literal("done"),
  revision: Schema.NonEmptyString,
  output: Schema.NonEmptyString,
  digest: Schema.NonEmptyString,
  mixed: Schema.Boolean,
  reuse: Schema.Struct({ encoded: Schema.Int, reused: Schema.Int }),
});

const Rendering = Schema.Union([Schema.Struct({ status: Schema.Literal("running") }), Done]);

export const render = Effect.fn("milestone5.render")(function* (
  dir: string,
  revision: string,
  range: FrameRange | "publish",
) {
  const mcp = yield* Mcp;
  const plan = range === "publish" ? { publish: true } : { range, focus: range.from };
  const expected = range === "publish" ? output : rangeOutput(revision, range);
  const frames = range === "publish" ? 900 : range.until - range.from;
  const start = yield* Clock.currentTimeMillis;
  const initial = yield* mcp.call("render", { id, composition: revision, ...plan }, Rendering);

  const done =
    initial.status === "running"
      ? yield* mcp
          .call("render", { id }, Rendering)
          .pipe(
            Effect.repeat({ while: (s) => s.status === "running" }),
            Effect.timeout("5 minutes"),
          )
      : initial;

  const elapsed = (yield* Clock.currentTimeMillis) - start;

  if (done.status !== "done" || done.output !== expected || done.revision !== revision)
    return yield* failure("MCP render returned the wrong output or revision");
  const { encoded, reused } = done.reuse;

  if (
    encoded < 0 ||
    reused < 0 ||
    encoded + reused !== frames ||
    done.digest !== (yield* digest(`${dir}/${expected}`))
  )
    return yield* failure("MCP render digest or frame accounting mismatch");

  return {
    elapsed,
    revision,
    output: done.output,
    digest: done.digest,
    mixed: done.mixed,
    encoded,
    reused,
  } satisfies Measurement;
});

const Failed = Schema.Struct({
  status: Schema.Literal("failed"),
  log: Schema.Array(Schema.String),
});

function denial(reply: typeof Tool.Type) {
  if (!reply.isError) {
    const result = Schema.decodeUnknownOption(Failed)(reply.structuredContent);

    if (Option.isNone(result)) return "unexpected-result";

    return result.value.log.some((line) => /video and its offset/i.test(line))
      ? "source-offset"
      : "other-render-failure";
  }

  // Effect sends declared Error failures as an isError result with a plain text block.
  const message = reply.content[0]?.text ?? "";

  if (/^another board run owns this item\b/i.test(message)) return "active-owner";

  if (
    /^(check the current run and any active render|this render is not authorized for the current run)\b/i.test(
      message,
    )
  )
    return "desktop-authorization";

  if (/stopped|expired/i.test(message)) return "expired";

  if (/open this workspace|unavailable|disconnected/i.test(message)) return "disconnected";

  if (/internal server error/i.test(message)) return "internal";

  return "other-tool-error";
}

export const rejectRange = Effect.fn("milestone5.rejectRange")(function* (
  revision: string,
  range: FrameRange,
  expected: "active-owner" | "desktop-authorization" | "source-offset",
) {
  const mcp = yield* Mcp;

  const reply = yield* mcp.invoke("render", {
    id,
    composition: revision,
    range,
    focus: range.from,
  });

  const actual = denial(reply);

  if (actual !== expected) return yield* failure(`Expected ${expected} rejection, got ${actual}`);

  return actual;
});
