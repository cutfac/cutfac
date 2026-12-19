import { Deferred, Effect, HashMap, Option, Queue, Ref, Schema, Stream } from "effect";

import { FrameRange, LiveComposition } from "../src/core/composition.ts";
import { failure, labeled } from "./sse-latency-args.ts";
import { monitorProcess, spawnChild } from "./sse-latency-process.ts";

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

export const launchMcp = Effect.fnUntraced(function* (
  root: string,
  cli: string,
  env: Record<string, string>,
) {
  const lines = yield* Queue.unbounded<Uint8Array>();
  const pending = yield* Ref.make(HashMap.empty<number, Deferred.Deferred<RpcResponse>>());
  const lastId = yield* Ref.make(0);
  const handle = yield* spawnChild(
    [cli, "mcp", "--workspace", root],
    { env, stdin: Stream.fromQueue(lines), stderr: "ignore" },
    "Cannot start MCP server",
  );
  const exitedError = yield* monitorProcess(handle, "MCP server");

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
    Queue.offer(lines, encoder.encode(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`));

  const rpc = Effect.fnUntraced(function* (method: string, params: Schema.JsonObject) {
    const id = yield* Ref.updateAndGet(lastId, (last) => last + 1);
    const answered = yield* Deferred.make<RpcResponse>();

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
  });

  const decodeError = labeled("Cannot decode MCP result");

  const decode = <A>(schema: Schema.Decoder<A>, input: Schema.Json | undefined) =>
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
