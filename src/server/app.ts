import { BunHttpServer } from "@effect/platform-bun";
import { Effect, Layer, Option, Result } from "effect";
import {
  FetchHttpClient,
  HttpRouter,
  HttpServerRespondable,
  HttpServerResponse,
  HttpStaticServer,
} from "effect/http";

import { AgentLatest } from "../core/agentLatest.ts";
import { RunRegistry } from "../core/agentRun.ts";
import type { CliEntry } from "../core/agents.ts";
import { FootagePreview } from "../core/compositionSource.ts";
import { EditMaterial } from "../core/editMaterial.ts";
import { GpuFrameExporter } from "../core/gpuFrameExporter.ts";
import { ImportRuns } from "../core/importRun.ts";
import { Renders } from "../core/render.ts";
import { settleInterruptedRuns } from "../core/runRecovery.ts";
import { ScrubPreview } from "../core/scrubPreview.ts";
import { agentProcessesLayer } from "../desktopPeer.ts";
import { serveDesktopRenders } from "../desktopRender.ts";
import { adoptionRoutes } from "./adoption.ts";
import { agentRoutes } from "./agents.ts";
import { approvalRoutes } from "./approvals.ts";
import { briefRoutes } from "./brief.ts";
import { compositionRoutes } from "./composition.ts";
import { desktopRenderHandler } from "./desktopRenderDispatch.ts";
import { editRoutes } from "./edits.ts";
import { fileRoutes } from "./files.ts";
import { filmRowRoutes } from "./filmRow.ts";
import { desktopGpuToken, gpuLayers } from "./gpu.ts";
import { requestGuard } from "./guard.ts";
import { historyRoutes } from "./history.ts";
import { importRoutes } from "./imports.ts";
import { itemRoutes } from "./items.ts";
import { keptRoutes } from "./kept.ts";
import { learnedRoutes } from "./learned.ts";
import { pointerFrameRoutes } from "./pointerFrames.ts";
import { previewRoutes } from "./previews.ts";
import { renderRoutes } from "./render.ts";
import { reportRoutes } from "./reports.ts";
import { sampleRoutes } from "./samples.ts";
import { withServerShutdown } from "./sse.ts";
import { styleCheckRoutes } from "./styleCheck.ts";
import { workspaceRoutes } from "./workspace.ts";

export interface ServerOptions {
  /** The built board, served at `/`. Without it the server is API-only. */
  readonly webDir?: string | undefined;
  /** How agents should launch this CLI, for registering the MCP server from the board. */
  readonly cli?: CliEntry | undefined;
}

export interface ListenOptions extends ServerOptions {
  readonly port: number;
  readonly hostname: string;
}

/** Uploads are whole videos, far past Bun's 128 MB default. */
const MAX_UPLOAD_BYTES = 8 * 1024 ** 3;

/** The built board, with unknown paths falling back to its index for client-side routing. */
const boardRoutes = (webDir: string) =>
  HttpRouter.addAll(
    Effect.gen(function* () {
      const assets = yield* HttpStaticServer.make({
        root: webDir,
        cacheControl: "public, max-age=31536000, immutable",
      });

      const spa = yield* HttpStaticServer.make({
        root: webDir,
        spa: true,
        cacheControl: "no-cache",
      });

      return [
        HttpRouter.route(
          "GET",
          "/assets/*",
          Effect.catch(assets, HttpServerRespondable.toResponse),
        ),
        HttpRouter.route("GET", "*", Effect.catch(spa, HttpServerRespondable.toResponse)),
      ];
    }),
  );

/**
 * Routes that need nothing are added on their own: in a route list they would widen the list's
 * error and requirement types to `any`.
 */
const staticRoutes = Layer.mergeAll(
  HttpRouter.add("GET", "/api/health", HttpServerResponse.jsonUnsafe({ ok: true })),
  HttpRouter.add(
    "*",
    "/api/*",
    HttpServerResponse.jsonUnsafe({ error: "No such API route" }, { status: 404 }),
  ),
);

const boardApi = (options: ServerOptions) => {
  const api = Layer.mergeAll(
    staticRoutes,
    workspaceRoutes,
    agentRoutes(options.cli),
    itemRoutes,
    keptRoutes,
    sampleRoutes,
    styleCheckRoutes,
    adoptionRoutes,
    filmRowRoutes,
    editRoutes,
    historyRoutes,
    compositionRoutes.pipe(Layer.provide([FootagePreview.layer, ScrubPreview.layer])),
    approvalRoutes,
    renderRoutes,
    importRoutes(options.cli),
    learnedRoutes,
    pointerFrameRoutes,
    previewRoutes,
    reportRoutes,
    briefRoutes,
    fileRoutes,
  );

  return options.webDir === undefined ? api : Layer.merge(api, boardRoutes(options.webDir));
};

/** Every route of the board's API, the workspace files, and the board itself. */
export const routes = (options: ServerOptions) =>
  boardApi(options).pipe(Layer.provide(Renders.layer));

/** Settles runs a previous server left behind, then remakes material it left half made. */
const recovery = Layer.effectDiscard(
  Effect.gen(function* () {
    const material = yield* EditMaterial;
    const runs = yield* RunRegistry;

    const isLive = (itemId: string, feedbackId: string) =>
      Effect.map(
        runs.active(itemId),
        Option.exists((run) => run.input.feedbackId === feedbackId),
      );

    yield* Effect.forkScoped(Effect.andThen(settleInterruptedRuns(isLive), material.resume));
  }),
);

const runtime = (options: ListenOptions) =>
  recovery.pipe(
    Layer.provideMerge(RunRegistry.layer(options.cli)),
    Layer.provideMerge(EditMaterial.layer),
  );

const serve = (options: ListenOptions) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const handshake = yield* Effect.result(desktopGpuToken(options.hostname));
      const board = Layer.merge(boardApi(options), requestGuard(options.hostname));
      const shared = Layer.merge(runtime(options), Renders.layer);

      if (Result.isFailure(handshake)) {
        const error = handshake.failure;
        yield* Effect.logWarning(error.message);

        // Only GPU work needs the failure. Don't start a dispatcher or expose GPU routes.
        const unavailable = Layer.succeed(GpuFrameExporter, {
          compatibility: () => Effect.fail(error),
          render: () => Effect.fail(error),
        });

        return HttpRouter.serve(board, { disableLogger: true }).pipe(
          Layer.provide(shared),
          Layer.provide(unavailable),
        );
      }

      const token = handshake.success;

      if (Option.isNone(token))
        return HttpRouter.serve(board, { disableLogger: true }).pipe(Layer.provide(shared));
      const gpu = yield* gpuLayers(token.value);
      const socket = Layer.effectDiscard(Effect.flatMap(desktopRenderHandler, serveDesktopRenders));

      return Layer.merge(
        HttpRouter.serve(Layer.merge(board, gpu.routes), { disableLogger: true }),
        socket,
      ).pipe(Layer.provide(shared), Layer.provide([gpu.exporter, agentProcessesLayer]));
    }),
  );

/** The board and its API on a local port. Needs the workspace; brings everything else. */
export const serverLayer = (options: ListenOptions) =>
  withServerShutdown(
    serve(options).pipe(
      Layer.provide([ImportRuns.layer, AgentLatest.layer]),
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(
        BunHttpServer.layer({
          port: options.port,
          hostname: options.hostname,
          maxRequestBodySize: MAX_UPLOAD_BYTES,
          // Uploads, ffmpeg-backed requests, and event streams all outlast Bun's 10 s default.
          idleTimeout: 0,
          // Backstop for requests still open after ServerShutdown ends the event streams, so a stop
          // can't hold the app's quit before it stops its agents and renders.
          gracefulShutdownTimeout: "1 second",
        }),
      ),
    ),
  );
