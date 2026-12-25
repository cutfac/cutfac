import {
  Cause,
  Context,
  type Crypto,
  Deferred,
  Effect,
  Exit,
  Fiber,
  type FileSystem,
  Layer,
  Option,
  type Path,
  Ref,
  Schema,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { McpSchema, McpServer } from "effect/ai";

import { COMPOSITION_COMMAND } from "../core/composition.ts";
import { CommandFailed, type Conflict } from "../core/errors.ts";
import type { FilmIntent } from "../core/filmRender.ts";
import { TICK, type RenderState } from "../core/renderState.ts";
import type { Workspace } from "../core/workspace.ts";
import { requestDesktopRender } from "../desktopRender.ts";
import { changedJob, RenderSession, sameJob } from "./renderSession.ts";

type Progress = SubscriptionRef.SubscriptionRef<Option.Option<RenderState>>;

const decodeProgressToken = Schema.decodeUnknownOption(McpSchema.ProgressToken);

// Only the current tool call owns its progress token, never the longer-lived socket.
const notify = Effect.fn("mcp.render.notify")(function* (latest: Progress) {
  const request = yield* Effect.serviceOption(McpSchema.McpRequestContext);

  const token = Option.flatMap(request, (ctx) =>
    decodeProgressToken(ctx.requestMetadata?.progressToken),
  );

  const server = yield* Effect.serviceOption(McpServer.McpServer);

  if (Option.isNone(token) || Option.isNone(server)) return;

  const sent = yield* Ref.make(-1);
  yield* SubscriptionRef.changes(latest).pipe(
    Stream.filter(Option.isSome),
    Stream.runForEach(
      Effect.fnUntraced(function* ({ value: { progress } }: Option.Some<RenderState>) {
        const done = progress.done ?? 0;

        if (done <= (yield* Ref.get(sent))) return;
        yield* Ref.set(sent, done);
        yield* server.value.notifications["notifications/progress"]({
          progressToken: token.value,
          progress: done,
          total: progress.total,
          message: `Cutfac Desktop: ${progress.stage}`,
        });
      }),
    ),
    Effect.forkScoped,
  );
});

const make = Effect.gen(function* () {
  const scope = yield* Scope.Scope;

  const services = yield* Effect.context<
    Workspace | Crypto.Crypto | Path.Path | FileSystem.FileSystem
  >();

  const { owner, disconnect, check } = yield* RenderSession;

  const probe = Effect.fn("mcp.render.probe")(
    function* (id: string) {
      yield* check(id);

      const reply = yield* requestDesktopRender(
        { kind: "probe", id, owner },
        () => Effect.void,
      ).pipe(Effect.raceFirst(disconnect));

      yield* check(id);

      return reply.kind === "ready";
    },
    Effect.orElseSucceed(() => false),
    Effect.provideContext(services),
  );

  const start = Effect.fn("mcp.render.startDesktop")(function* (
    intent: FilmIntent,
    output: string,
  ) {
    const latest = yield* SubscriptionRef.make(Option.none<RenderState>());
    const mismatch = yield* Deferred.make<never, Conflict>();
    const ended = yield* Deferred.make<void>();

    const matches = (state: RenderState) =>
      state.item === intent.id &&
      state.command === COMPOSITION_COMMAND &&
      state.revision === intent.revision &&
      state.output === output &&
      state.label === intent.label;

    const progress = Effect.fnUntraced(function* (state: RenderState) {
      const previous = yield* SubscriptionRef.get(latest);

      if (!matches(state) || Option.exists(previous, (prev) => !sameJob(prev, state))) {
        yield* Deferred.fail(mismatch, changedJob());

        return;
      }

      if (state.status === "running") yield* SubscriptionRef.set(latest, Option.some(state));
    });

    const expired =
      owner === undefined
        ? Effect.never
        : Effect.sleep(TICK).pipe(Effect.andThen(check(intent.id)), Effect.forever);

    const request = requestDesktopRender({ kind: "render", intent, owner }, progress);

    const fiber = yield* Effect.raceAllFirst([
      disconnect,
      expired,
      Deferred.await(mismatch),
      request,
    ]).pipe(
      Effect.ensuring(Deferred.succeed(ended, undefined)),
      Effect.forkIn(scope),
      Effect.setContext(services),
    );

    const wait = Effect.gen(function* () {
      yield* notify(latest);
      const finished = yield* Fiber.await(fiber).pipe(Effect.timeoutOption("40 seconds"));
      const current = yield* SubscriptionRef.get(latest);

      if (Option.isNone(finished)) {
        if (Option.isSome(current)) return current.value;

        return yield* new CommandFailed({
          message:
            "No progress from Cutfac Desktop. Reopen this workspace and check compose before retrying.",
        });
      }

      if (Exit.isFailure(finished.value) && Cause.hasInterrupts(finished.value.cause))
        return yield* new CommandFailed({
          message: "The render was cancelled. Ask before retrying.",
        });
      const reply = yield* finished.value;

      if (
        reply.kind !== "result" ||
        reply.state.status === "running" ||
        !matches(reply.state) ||
        Option.exists(current, (prev) => !sameJob(prev, reply.state)) ||
        (yield* Deferred.isDone(mismatch))
      )
        return yield* changedJob();

      return reply.state;
    }).pipe(Effect.scoped);

    return { wait, cancel: Fiber.interrupt(fiber), settled: Deferred.isDone(ended) };
  });

  return { probe, start };
});

export class DesktopRenders extends Context.Service<DesktopRenders, Effect.Success<typeof make>>()(
  "cutfac/mcp/DesktopRenders",
) {
  static readonly layer = Layer.effect(DesktopRenders, make);
}
