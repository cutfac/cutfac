import {
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Ref,
  Result,
  Schema,
  Scope,
  Stdio,
  Stream,
  SynchronizedRef,
} from "effect";

import { Conflict, InvalidRequest } from "../core/errors.ts";
import { Workspace } from "../core/workspace.ts";
import * as Desktop from "../desktopControl.ts";
import { ControlPresence, type ControlState } from "../desktopControlProtocol.ts";

const mismatchError = (root: string, active: string) =>
  new Conflict({
    message: `This session is bound to ${root}, but Cutfac is active in ${active}. Switch back to the bound workspace or reconnect in a new session.`,
  });

export const matchingState = (root: string, state: ControlState) =>
  root === state.workspace.root
    ? Effect.succeed(state)
    : Effect.fail(mismatchError(root, state.workspace.root));

export const McpSession = Context.Reference<{
  readonly check: Effect.Effect<void, Conflict>;
  readonly observe: (state: ControlState) => Effect.Effect<ControlState, Conflict>;
  readonly begin: Effect.Effect<void>;
  readonly end: Effect.Effect<void>;
}>("cutfac/mcp/Session", {
  defaultValue: () => ({
    check: Effect.void,
    observe: Effect.succeed,
    begin: Effect.void,
    end: Effect.void,
  }),
});

const initialize = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      method: Schema.Literal("initialize"),
      params: Schema.Struct({ clientInfo: ControlPresence.fields.clientInfo }),
    }),
  ),
);

export const sessionLayer = (agent: Option.Option<string>, desktop: boolean, dir: string) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const { root } = yield* Workspace;

      if (desktop && root !== dir) {
        return yield* new InvalidRequest({
          message: `Cutfac workspace ${dir} changed. Reconnect to try again.`,
        });
      }

      const services =
        yield* Effect.context<Effect.Services<ReturnType<typeof Desktop.readControl>>>();

      const mismatch = yield* Ref.make(Option.none<string>());

      const observe = Effect.fn("McpSession.observe")(function* (state: ControlState) {
        if (desktop) {
          const active = state.workspace.root;
          yield* Ref.set(mismatch, active === root ? Option.none() : Option.some(active));
        }

        return yield* matchingState(root, state);
      });

      const check = desktop
        ? Effect.gen(function* () {
            const read = yield* Desktop.readControl(false).pipe(
              Effect.provideContext(services),
              Effect.result,
            );

            if (Result.isSuccess(read)) return yield* Effect.asVoid(observe(read.success));

            const observed = yield* Ref.get(mismatch);

            if (Option.isSome(observed)) return yield* mismatchError(root, observed.value);

            if (read.failure.unavailable === true) return;

            return yield* new Conflict({
              message: `This session is bound to ${root}, and Cutfac Desktop is not ready on that workspace (${read.failure.message}). Switch back to the bound workspace or reconnect in a new session.`,
            });
          })
        : Effect.void;

      const scope = yield* Scope.fork(yield* Effect.scope);
      const publish = yield* Scope.provide(Desktop.makePresence, scope);

      const activity = yield* SynchronizedRef.make({
        identity: Option.none<ControlPresence["clientInfo"]>(),
        count: 0,
        closed: false,
      });

      const change = (delta: number, identity?: ControlPresence["clientInfo"]) =>
        SynchronizedRef.updateEffect(activity, (last) =>
          Effect.gen(function* () {
            if (last.closed) return last;
            const count = last.count + delta;
            const client = identity !== undefined ? Option.some(identity) : last.identity;

            if (
              Option.isSome(client) &&
              (identity !== undefined || (count === 0) !== (last.count === 0))
            ) {
              yield* publish({
                root,
                agent: Option.getOrElse(agent, () => client.value.name),
                clientInfo: client.value,
                working: count > 0,
              });
            }

            return { ...last, count, identity: client };
          }),
        );

      const stdio = yield* Stdio.Stdio;

      const stdin = stdio.stdin.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.tap((line) => {
          if (!line.includes("initialize")) return Effect.void;
          const request = initialize(line);

          return Option.isSome(request) ? change(0, request.value.params.clientInfo) : Effect.void;
        }),
        Stream.map((line) => `${line}\n`),
        Stream.encodeText,
        // RPC drains active calls after EOF; their finalizers must not reconnect.
        Stream.ensuring(
          Effect.andThen(
            SynchronizedRef.update(activity, (last) => ({ ...last, closed: true })),
            Scope.close(scope, Exit.void),
          ),
        ),
      );

      return Context.make(McpSession, { check, observe, begin: change(1), end: change(-1) }).pipe(
        Context.add(Stdio.Stdio, Stdio.make({ ...stdio, stdin })),
      );
    }),
  );
