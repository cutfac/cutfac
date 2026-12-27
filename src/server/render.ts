import { Effect, Option, Queue, Ref, type Scope, Stream } from "effect";
import { HttpRouter } from "effect/http";

import { changeFeed } from "../core/changeFeed.ts";
import { getItem } from "../core/items.ts";
import {
  readRender,
  RENDERS_DIR,
  renderStatePath,
  requestStop,
  runningRenders,
} from "../core/render.ts";
import { ANY_CHANGE, Workspace, type WorkspaceService } from "../core/workspace.ts";
import { json, raw, withId } from "./respond.ts";
import { eventStream, sseEvent } from "./sse.ts";

const ACTIVE_CHECK_EVERY = "1 second";

const watchRenderStream = <A, E>(
  ws: WorkspaceService,
  matches: (path: string) => boolean,
  read: Effect.Effect<A, E, Workspace>,
  active: (value: A) => boolean,
) =>
  Stream.unwrap(
    Effect.gen(function* () {
      yield* ws.mkdir(RENDERS_DIR).pipe(Effect.ignore);
      const wake = yield* Queue.sliding<void>(1);
      yield* Effect.addFinalizer(() => Queue.shutdown(wake));
      const watcherEnded = yield* Ref.make(false);
      const notify = Queue.offer(wake, undefined);
      yield* ws.watchChanges(matches).pipe(
        Stream.runForEach(() => notify),
        Effect.ensuring(Effect.andThen(Ref.set(watcherEnded, true), notify)),
        Effect.forkScoped({ startImmediately: true }),
      );

      const poll = Effect.provideService(read, Workspace, ws).pipe(Effect.option);
      const wait = Queue.take(wake);

      const next = Effect.fnUntraced(function* (state: "initial" | "active" | "idle") {
        if (state !== "initial") {
          if (state === "active" || (yield* Ref.get(watcherEnded)))
            yield* wait.pipe(Effect.timeoutOption(ACTIVE_CHECK_EVERY));
          else yield* wait;
        }

        const value = yield* poll;

        return [value, Option.isNone(value) || active(value.value) ? "active" : "idle"] as const;
      });

      return Stream.unfold("initial", next).pipe(
        Stream.filter(Option.isSome),
        Stream.map(({ value }) => value),
      );
    }),
  );

/**
 * The item's latest render as it changes: a `render` event with it as JSON, or `null` while the
 * item has none.
 */
export const renderEvents = (ws: WorkspaceService, id: string) => {
  const target = renderStatePath(id);

  return watchRenderStream(
    ws,
    (changed) => changed === target || changed === RENDERS_DIR || changed === ANY_CHANGE,
    readRender(id),
    (state) => Option.exists(state, (render) => render.status === "running"),
  ).pipe(
    Stream.map((value) => JSON.stringify(Option.getOrNull(value))),
    Stream.changes,
    Stream.map((data) => sseEvent("render", data)),
  );
};

const renderStream = withId((id) =>
  Effect.gen(function* () {
    yield* getItem(id);

    return yield* eventStream(renderEvents(yield* Workspace, id));
  }),
);

export const sharedRenderChanges = Effect.fnUntraced(function* (
  ws: WorkspaceService,
  scope: Scope.Scope,
) {
  // Bun's recursive Linux watcher can miss directories created after it starts.
  yield* ws.mkdir(RENDERS_DIR).pipe(Effect.ignore);

  const transitions = watchRenderStream(
    ws,
    (changed) =>
      changed === RENDERS_DIR ||
      changed === ANY_CHANGE ||
      (changed.startsWith(`${RENDERS_DIR}/`) && changed.endsWith(".json")),
    runningRenders(),
    (items) => items.length > 0,
  ).pipe(
    Stream.map((items) => items.join("\n")),
    Stream.changes,
    Stream.drop(1),
    Stream.map(() => RENDERS_DIR),
  );

  const shared = yield* changeFeed(transitions, scope, { anyChange: RENDERS_DIR });

  return Stream.map(shared, (path) => sseEvent("change", path));
});

/** Renders the agents run, which the board follows beside the preview and can stop. */
export const renderRoutes = HttpRouter.addAll([
  raw("GET", "/api/item/render", renderStream),
  json(
    "POST",
    "/api/item/render/stop",
    withId((id) => Effect.andThen(requestStop(id), Effect.map(readRender(id), Option.getOrNull))),
  ),
]);
