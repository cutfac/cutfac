import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { StaleRevision } from "../core/errors.ts";

/** Every error a route can fail with carries a tag and a message for the board to show. */
export interface Failure {
  readonly _tag: string;
  readonly message: string;
}

type Method = "GET" | "POST" | "PATCH";

const STATUS_BY_TAG = new Map([
  ["NotFound", 404],
  ["InvalidRequest", 400],
  ["SchemaError", 400],
  ["MultipartError", 400],
  // Request bodies that are not JSON; route misses never reach the JSON routes.
  ["HttpServerError", 400],
  ["Conflict", 409],
  // Nothing was saved; `stale` says which part of the item changed, for the board to read again.
  ["StaleRevision", 409],
  // The desktop app's free version made all of its videos; the board offers the paid plan.
  ["FreeLimitReached", 402],
  ["FetchFailed", 502],
]);

const isStale = Schema.is(StaleRevision);

export const failureResponse = (error: Failure) => {
  const status = STATUS_BY_TAG.get(error._tag) ?? 500;

  const body = isStale(error)
    ? { error: error.message, stale: { part: error.part, current: error.current } }
    : { error: error.message || error._tag };

  const response = HttpServerResponse.jsonUnsafe(body, { status });

  return status >= 500 ? Effect.as(Effect.logError(error), response) : Effect.succeed(response);
};

/** Encode a route's result as JSON, and any failure as `{ error }` with a matching status. */
const respond = <A, E extends Failure, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.flatMap((body) => HttpServerResponse.json(body)),
    Effect.catch(failureResponse),
  );

/** A JSON route: the handler's result as the body, its failure as `{ error }`. */
export const json = <A, E extends Failure, R>(
  method: Method,
  path: HttpRouter.PathInput,
  handler: Effect.Effect<A, E, R>,
) => HttpRouter.route(method, path, respond(handler));

/** A route that builds its own response, such as a stream or a file; its failure is `{ error }`. */
export const raw = <E extends Failure, R>(
  method: Method,
  path: HttpRouter.PathInput,
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) => HttpRouter.route(method, path, Effect.catch(handler, failureResponse));

const IdQuery = Schema.Struct({ id: Schema.NonEmptyString });

export const queryId = Effect.map(
  HttpServerRequest.schemaSearchParams(IdQuery),
  (query) => query.id,
);

/** A route about the item or import named by `?id=`. */
export const withId = <A, E, R>(f: (id: string) => Effect.Effect<A, E, R>) =>
  Effect.flatMap(queryId, f);
