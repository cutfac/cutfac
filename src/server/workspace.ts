import { type Crypto, Effect, Option, Schema, Stream } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { RunRegistry } from "../core/agentRun.ts";
import { liveComposition, sourceFile } from "../core/compositionStore.ts";
import { formatStatuses } from "../core/formatSpec.ts";
import { openFeedback, requireItemDir } from "../core/items.ts";
import { getFormat, listFormats } from "../core/library.ts";
import { ANY_CHANGE, Workspace } from "../core/workspace.ts";
import { planStatus } from "../plan.ts";
import { renderEvents, sharedRenderChanges } from "./render.ts";
import { json, raw, withId } from "./respond.ts";
import { runEvents } from "./runStream.ts";
import { eventStream, sseEvent } from "./sse.ts";

const workspaceInfo = Effect.gen(function* () {
  const ws = yield* Workspace;

  const [formats, feedback] = yield* Effect.all([listFormats(), openFeedback()], {
    concurrency: "unbounded",
  });

  return {
    name: ws.config.name,
    root: ws.root,
    config: ws.config,
    formats,
    openFeedback: feedback.length,
  };
});

const EventsQuery = Schema.Struct({ id: Schema.optionalKey(Schema.NonEmptyString) });

/**
 * Workspace paths that changed on disk, renders starting or ending, and items whose agent asks the
 * board or has its asking settled, so agent work appears without a reload.
 */
const changesRoute = Effect.fnUntraced(function* (renders: Stream.Stream<Uint8Array>) {
  const ws = yield* Workspace;
  const runs = yield* RunRegistry;

  const { id } = yield* HttpServerRequest.schemaSearchParams(EventsQuery);

  const root = ws.config.paths.items.normalize().replace(/\/+$/u, "") + "/";

  const files = ws.changes.pipe(
    Stream.groupedWithin(256, "300 millis"),
    Stream.map((batch) => {
      const paths = [...new Set(batch.map((path) => path.normalize()))];

      if (batch.includes(ANY_CHANGE) || !paths.every((path) => path.startsWith(root)))
        return sseEvent("change", "workspace");

      return sseEvent(
        "change",
        JSON.stringify({ items: paths.map((path) => path.slice(root.length)) }),
      );
    }),
  );

  const changes = Stream.mergeAll(
    [files, renders, Stream.map(runs.asks, (key) => sseEvent("change", key))],
    { concurrency: "unbounded" },
  );

  if (id === undefined) return yield* eventStream(changes);
  const folder = yield* Effect.option(requireItemDir(id));

  if (Option.isNone(folder)) return yield* eventStream(changes);
  const dir = folder.value;
  const file = sourceFile({ dir });
  const context = yield* Effect.context<Workspace | Crypto.Crypto>();

  const changed = liveComposition({ dir }).pipe(
    Effect.map((current) => sseEvent("composition", JSON.stringify(Option.getOrNull(current)))),
    Effect.orElseSucceed(() => sseEvent("composition", id)),
    Effect.provideContext(context),
  );

  return yield* eventStream(
    Stream.mergeAll(
      [
        changes,
        runEvents(runs, id),
        renderEvents(ws, id),
        ws.fileChanges(file).pipe(Stream.mapEffect(() => changed)),
      ],
      { concurrency: "unbounded" },
    ),
  );
});

export const workspaceRoutes = HttpRouter.addAll(
  Effect.gen(function* () {
    const renders = yield* sharedRenderChanges(yield* Workspace, yield* Effect.scope);

    return [
      json("GET", "/api/workspace", workspaceInfo),
      json("GET", "/api/plan", planStatus()),
      json("GET", "/api/feedback", openFeedback()),
      json("GET", "/api/formats", listFormats()),
      json("GET", "/api/formats/status", formatStatuses()),
      json("GET", "/api/format", withId(getFormat)),
      raw("GET", "/api/events", changesRoute(renders)),
    ];
  }),
);
