// Shared Chrome DevTools Protocol client for the composition tools.
// @effect-diagnostics strictEffectProvide:off
import { Effect, Ref, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { Socket } from "effect/socket";

export class CdpError extends Schema.TaggedError<CdpError>()("CdpError", {
  message: Schema.String,
}) {}

export const failure = (message: string) => new CdpError({ message });

const labeled = (label: string) => (cause: { readonly message: string }) =>
  failure(`${label}: ${cause.message}`);

const required = (value: string | undefined, message: string): Effect.Effect<string, CdpError> =>
  value === undefined ? Effect.fail(failure(message)) : Effect.succeed(value);

export const connect = Effect.fnUntraced(function* (port: number) {
  const client = yield* HttpClient.HttpClient,
    listUrl = `http://127.0.0.1:${port}/json/list`,
    pages = yield* client.get(listUrl).pipe(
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
    ),
    page = pages.find(
      (candidate) => candidate.type === "page" && !candidate.url.startsWith("devtools://"),
    ),
    webSocketDebuggerUrl = yield* required(
      page?.webSocketDebuggerUrl,
      page === undefined
        ? `No board page found at http://127.0.0.1:${port}`
        : `DevTools page ${page.url} has no webSocketDebuggerUrl`,
    ),
    socket = yield* Socket.makeWebSocket(webSocketDebuggerUrl),
    pull = yield* Socket.readerString(socket).pipe(
      Effect.mapError(labeled("Cannot open DevTools WebSocket")),
    ),
    writer = yield* socket.writer,
    nextId = yield* Ref.make(0),
    codec = {
      message: Schema.decodeUnknownEffect(
        Schema.fromJsonString(
          Schema.Struct({
            id: Schema.optional(Schema.Finite),
            result: Schema.optional(Schema.Json),
            error: Schema.optional(Schema.Struct({ message: Schema.String })),
          }),
        ),
      ),
      encode: Schema.encodeEffect(
        Schema.fromJsonString(
          Schema.Struct({
            id: Schema.Finite,
            method: Schema.String,
            params: Schema.JsonObject,
          }),
        ),
      ),
      evaluate: Schema.decodeUnknownEffect(
        Schema.Struct({
          result: Schema.Struct({ type: Schema.String, value: Schema.optional(Schema.String) }),
          exceptionDetails: Schema.optional(
            Schema.Struct({
              text: Schema.String,
              exception: Schema.optional(
                Schema.Struct({ description: Schema.optional(Schema.String) }),
              ),
            }),
          ),
        }),
      ),
    };

  const waitForReply = Effect.fnUntraced(function* (id: number) {
    while (true) {
      const frames = yield* pull.pipe(Effect.mapError(labeled("Cannot read from DevTools")));

      for (const frame of frames) {
        const message = yield* codec
          .message(frame)
          .pipe(Effect.mapError(labeled("Cannot decode DevTools message")));

        if (message.id !== id) continue;

        if (message.error !== undefined)
          return yield* failure(`DevTools error: ${message.error.message}`);

        return message.result;
      }
    }
  });

  const send = Effect.fnUntraced(function* (method: string, params: Schema.JsonObject) {
    const id = yield* Ref.updateAndGet(nextId, (value) => value + 1);

    const text = yield* codec
      .encode({ id, method, params })
      .pipe(Effect.mapError(labeled("Cannot encode DevTools request")));

    const written = writer.write(text).pipe(Effect.mapError(labeled("Cannot write to DevTools")));

    return yield* written.pipe(
      Effect.andThen(waitForReply(id)),
      Effect.timeoutOrElse({
        duration: "10 seconds",
        orElse: () => Effect.fail(failure(`DevTools did not respond to ${method}`)),
      }),
    );
  });

  const evaluate = Effect.fnUntraced(function* (expression: string) {
    const result = yield* send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });

    const reply = yield* codec
      .evaluate(result)
      .pipe(Effect.mapError(labeled("Unexpected Runtime.evaluate reply")));

    if (reply.exceptionDetails !== undefined)
      return yield* failure(
        `Page error: ${reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text}`,
      );

    return reply.result.value;
  });

  return { send, evaluate };
});
