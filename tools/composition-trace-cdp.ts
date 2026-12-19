// Chrome DevTools Protocol connection and trace event collection for tools/composition-trace.ts.
import { Deferred, Effect, Ref, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { Socket } from "effect/socket";

import { TraceEvent } from "./composition-trace-flow.ts";

export class TraceError extends Schema.TaggedError<TraceError>()("TraceError", {
  message: Schema.String,
}) {}

export const failure = (message: string) => new TraceError({ message });

export const labeled =
  (label: string) =>
  (cause: { readonly message: string }): TraceError =>
    failure(`${label}: ${cause.message}`);

export const required = (
  value: string | undefined,
  message: string,
): Effect.Effect<string, TraceError> =>
  value === undefined ? Effect.fail(failure(message)) : Effect.succeed(value);

const Envelope = Schema.Struct({
  id: Schema.optional(Schema.Finite),
  result: Schema.optional(Schema.Json),
  error: Schema.optional(Schema.Struct({ message: Schema.String })),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Json),
});

type Envelope = typeof Envelope.Type;

interface Reply {
  readonly ok: boolean;
  readonly result: Schema.Json | undefined;
  readonly message: string;
}

const Collected = Schema.Struct({ value: Schema.Array(TraceEvent) });

const EvaluateReply = Schema.Struct({
  result: Schema.Struct({ type: Schema.String, value: Schema.optional(Schema.String) }),
  exceptionDetails: Schema.optional(
    Schema.Struct({
      text: Schema.String,
      exception: Schema.optional(Schema.Struct({ description: Schema.optional(Schema.String) })),
    }),
  ),
});

export const connected = Effect.fnUntraced(function* (port: number) {
  const client = yield* HttpClient.HttpClient;
  const listUrl = `http://127.0.0.1:${port}/json/list`;

  const pages = yield* client.get(listUrl).pipe(
    Effect.flatMap(
      HttpClientResponse.schemaBodyJson(
        Schema.Array(
          Schema.Struct({
            type: Schema.String,
            url: Schema.String,
            webSocketDebuggerUrl: Schema.optional(Schema.String),
          }),
        ),
      ),
    ),
    Effect.mapError(labeled(`Cannot reach DevTools at ${listUrl}`)),
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () => Effect.fail(failure(`DevTools did not respond at ${listUrl}`)),
    }),
  );

  const page = pages.find(
    (candidate) => candidate.type === "page" && !candidate.url.startsWith("devtools://"),
  );

  const webSocketDebuggerUrl = yield* required(
    page?.webSocketDebuggerUrl,
    page === undefined
      ? `No board page found at http://127.0.0.1:${port}`
      : `DevTools page ${page.url} has no webSocketDebuggerUrl`,
  );

  const socket = yield* Socket.makeWebSocket(webSocketDebuggerUrl);

  const pull = yield* Socket.readerString(socket).pipe(
    Effect.mapError(labeled("Cannot open DevTools WebSocket")),
  );

  const writer = yield* socket.writer;
  const nextId = yield* Ref.make(0);
  const pending = yield* Ref.make<Deferred.Deferred<Reply> | undefined>(undefined);
  const events = yield* Ref.make<Array<TraceEvent>>([]);
  const tracingComplete = yield* Deferred.make<void>();
  const decodeEnvelope = Schema.decodeUnknownEffect(Schema.fromJsonString(Envelope));

  const encodeRequest = Schema.encodeEffect(
    Schema.fromJsonString(
      Schema.Struct({ id: Schema.Finite, method: Schema.String, params: Schema.JsonObject }),
    ),
  );

  const decodeCollected = Schema.decodeUnknownEffect(Collected);
  const decodeEvaluate = Schema.decodeUnknownEffect(EvaluateReply);

  const reader = Effect.gen(function* () {
    while (true) {
      const frames = yield* pull.pipe(Effect.mapError(labeled("Cannot read from DevTools")));

      for (const frame of frames) {
        const message: Envelope = yield* decodeEnvelope(frame).pipe(
          Effect.mapError(labeled("Cannot decode DevTools message")),
        );

        if (message.method === undefined) {
          const waiter = yield* Ref.getAndSet(pending, undefined);

          if (waiter !== undefined)
            yield* Deferred.succeed(waiter, {
              ok: message.error === undefined,
              result: message.result,
              message: message.error?.message ?? "",
            });
        } else if (message.method === "Tracing.dataCollected" && message.params !== undefined) {
          const collected = yield* decodeCollected(message.params).pipe(
            Effect.mapError(labeled("Cannot decode trace events")),
          );

          yield* Ref.update(events, (list) => {
            list.push(...collected.value);

            return list;
          });
        } else if (message.method === "Tracing.tracingComplete") {
          yield* Deferred.succeed(tracingComplete, undefined);
        }
      }
    }
  });

  yield* Effect.forkScoped(reader);

  const send = Effect.fnUntraced(function* (method: string, params: Schema.JsonObject) {
    const id = yield* Ref.updateAndGet(nextId, (value) => value + 1);
    const waiter = yield* Deferred.make<Reply>();

    yield* Ref.set(pending, waiter);

    const text = yield* encodeRequest({ id, method, params }).pipe(
      Effect.mapError(labeled("Cannot encode DevTools request")),
    );

    const written = writer.write(text).pipe(Effect.mapError(labeled("Cannot write to DevTools")));

    const reply = yield* written.pipe(
      Effect.andThen(Deferred.await(waiter)),
      Effect.timeoutOrElse({
        duration: "10 seconds",
        orElse: () => Effect.fail(failure(`DevTools did not respond to ${method}`)),
      }),
    );

    if (!reply.ok) return yield* failure(`DevTools error: ${reply.message}`);

    return reply.result;
  });

  const evaluate = Effect.fnUntraced(function* (expression: string) {
    const result = yield* send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });

    const reply = yield* decodeEvaluate(result).pipe(
      Effect.mapError(labeled("Unexpected Runtime.evaluate reply")),
    );

    if (reply.exceptionDetails !== undefined)
      return yield* failure(
        `Page error: ${reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text}`,
      );

    return reply.result.value;
  });

  const waitTracingComplete = Deferred.await(tracingComplete).pipe(
    Effect.timeoutOrElse({
      duration: "10 seconds",
      orElse: () => Effect.fail(failure("DevTools did not finish tracing")),
    }),
  );

  return { send, evaluate, events: Ref.get(events), waitTracingComplete };
});
