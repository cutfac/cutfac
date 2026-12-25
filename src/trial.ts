import { homedir } from "node:os";

import { BunHttpServer, BunRuntime, BunServices } from "@effect/platform-bun";
import { Config, Effect, Layer, Schema } from "effect";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse as Response,
  HttpStaticServer,
  HttpServerRespondable,
} from "effect/http";

import { deliveredFile, orderStatus, requestChanges, submitOrder } from "./core/trial.ts";
import { Access, Asset, Order, Revision } from "./core/trialSchema.ts";
import { Workspace } from "./core/workspace.ts";
import { initWorkspace } from "./core/workspaceRoot.ts";
import { requestGuard } from "./server/guard.ts";

const root = homedir() + "/Cutfac Requests";

const access = Effect.flatMap(HttpServerRequest.HttpServerRequest, (req) =>
  Schema.decodeUnknownEffect(Access)(req.headers["x-request-key"]),
);

const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

const codes = new Map([
  ["NotFound", 404],
  ["Conflict", 409],
  ["SchemaError", 400],
  ["HttpServerError", 400],
]);

const error = (cause: { readonly _tag: string }) =>
  Effect.succeed(Response.empty({ status: codes.get(cause._tag) ?? 500, headers }));

const routes = HttpRouter.addAll([
  HttpRouter.route(
    "POST",
    "/request",
    Effect.gen(function* () {
      const key = yield* access;
      const order = yield* HttpServerRequest.schemaBodyJson(Order);
      yield* submitOrder(key, order);

      return Response.empty({ status: 204, headers });
    }).pipe(Effect.catch(error)),
  ),
  HttpRouter.route(
    "GET",
    "/status",
    Effect.gen(function* () {
      return Response.jsonUnsafe(yield* orderStatus(yield* access), { headers });
    }).pipe(Effect.catch(error)),
  ),
  HttpRouter.route(
    "POST",
    "/revision",
    Effect.gen(function* () {
      yield* requestChanges(yield* access, yield* HttpServerRequest.schemaBodyJson(Revision));

      return Response.empty({ status: 204, headers });
    }).pipe(Effect.catch(error)),
  ),
  HttpRouter.route(
    "GET",
    "/download",
    Effect.gen(function* () {
      const { round, name } = yield* HttpServerRequest.schemaSearchParams(
        Schema.Struct({ round: Schema.FiniteFromString, name: Asset }),
      );

      const path = yield* deliveredFile(yield* access, round, name);

      return yield* Response.file(path, {
        contentType: "application/octet-stream",
        headers: { ...headers, "content-disposition": `attachment; filename="${name}"` },
      });
    }).pipe(Effect.catch(error)),
  ),
]);

const site = HttpRouter.addAll(
  Effect.map(
    HttpStaticServer.make({
      root: new URL("../dist/trial/", import.meta.url).pathname,
      index: "try.html",
    }),
    (handler) => [
      HttpRouter.route("GET", "*", Effect.catch(handler, HttpServerRespondable.toResponse)),
    ],
  ),
);

const workspace = Layer.unwrap(
  Effect.as(initWorkspace(root, { name: "Cutfac Requests" }), Workspace.layer(root)),
);

Layer.unwrap(
  Effect.gen(function* () {
    const hostname = yield* Config.String("TRIAL_HOST").pipe(Config.withDefault("127.0.0.1"));

    return HttpRouter.serve(Layer.mergeAll(routes, site, requestGuard(hostname)), {
      disableLogger: true,
    }).pipe(
      Layer.provide(workspace),
      Layer.provide(BunHttpServer.layer({ hostname, port: 5188, maxRequestBodySize: 16384 })),
    );
  }),
).pipe(
  Layer.provide(BunServices.layer),
  Layer.launch,

  BunRuntime.runMain,
);
