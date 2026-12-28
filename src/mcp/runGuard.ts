import { Context, Effect, Layer, Option } from "effect";

import { Conflict } from "../core/errors.ts";
import type { RunToken } from "../core/runOwnership.ts";
import type { AgentRun } from "../core/schema.ts";

/** The run token this MCP server was started with, when its agent runs from the board. */
export class McpRun extends Context.Service<McpRun, { readonly token: Option.Option<RunToken> }>()(
  "cutfac/McpRun",
) {
  static readonly layer = (token: Option.Option<RunToken>) =>
    Layer.succeed(McpRun, McpRun.of({ token }));
}

const ENDED =
  "This run has ended (the user stopped or restarted it on the board), so Cutfac did not save this change. Stop working on this request and end your reply; don't retry.";

const checkRun = Effect.fnUntraced(function* () {
  const { token } = yield* McpRun;

  if (Option.isNone(token)) return token;

  const own = token.value;
  const { getItem } = yield* Effect.promise(() => import("../core/items.ts"));

  const run = yield* getItem(own.item).pipe(
    Effect.map((source) =>
      Option.fromUndefinedOr(source.doc.feedback.find((entry) => entry.id === own.request)?.run),
    ),
    Effect.catchTag("NotFound", () => Effect.succeed(Option.none<AgentRun>())),
  );

  const running = Option.match(run, {
    onNone: () => false,
    onSome: (state) => state.id === own.run && state.status === "running",
  });

  if (!running) return yield* new Conflict({ message: ENDED });

  return token;
});

/** Refuses every write when this MCP server holds a token for a run that is no longer running. */
export const guardRun = Effect.fn("runGuard.guardRun")(function* () {
  yield* checkRun();
});

export const guardWrite = Effect.fn("runGuard.guardWrite")(function* (
  item: string,
  feedbackId: string | undefined,
) {
  const token = yield* checkRun();

  if (feedbackId === undefined) return;

  if (Option.isSome(token) && token.value.item === item && token.value.request === feedbackId)
    return;

  const [{ getItem }, { runIsLive }] = yield* Effect.promise(() =>
    Promise.all([import("../core/items.ts"), import("../core/runOwnership.ts")]),
  );

  const target = yield* getItem(item);
  const request = target.doc.feedback.find((entry) => entry.id === feedbackId);

  if (request === undefined) return;

  if (request.status === "open" && request.waiting !== undefined)
    return yield* new Conflict({
      message:
        "This request is waiting for the board's agent. Leave it, or cancel it on the board first.",
    });

  const run = request.run;

  if (run !== undefined && run.owned === true && (yield* runIsLive(run)))
    return yield* new Conflict({
      message: "The board's agent is working on this request. Leave it, or stop that run first.",
    });
});
