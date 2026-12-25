import { type Effect, Match, Schema } from "effect";

import {
  CommandFailed,
  Conflict,
  type CutfacError,
  FetchFailed,
  InvalidRequest,
  ItemPart,
  NotFound,
  WorkspaceError,
} from "./core/errors.ts";
import { FilmIntent } from "./core/filmRender.ts";
import { staleRevision } from "./core/itemRevision.ts";
import { RenderState } from "./core/renderState.ts";
import { RunToken } from "./core/runOwnership.ts";
import { FreeLimitReached } from "./plan.ts";

const owner = Schema.optional(RunToken);

export const DesktopRequest = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("probe"), id: FilmIntent.fields.id, owner }),
  Schema.Struct({ kind: Schema.Literal("render"), intent: FilmIntent, owner }),
]);

export type DesktopRequest = typeof DesktopRequest.Type;

export const DesktopReply = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("ready") }),
  Schema.Struct({ kind: Schema.Literal("result"), state: RenderState }),
]);

export type DesktopReply = typeof DesktopReply.Type;

export type DesktopHandler = (
  peer: number,
  request: DesktopRequest,
  progress: (state: RenderState) => Effect.Effect<void>,
  connected: Effect.Effect<boolean>,
) => Effect.Effect<DesktopReply, CutfacError | FreeLimitReached>;

export const unavailable = () =>
  new CommandFailed({
    message:
      "Open this workspace in Cutfac Desktop, then retry render. If it’s already open, close duplicate windows and reopen the workspace.",
  });

const Revision = Schema.String.check(
  Schema.isPattern(
    /^(?:|none|(?:derived:)?[0-9a-f]{64}|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z)$/,
  ),
);

const validRevision = Schema.is(Revision);

const Failure = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("error"),
    code: Schema.Literals([
      "NotFound",
      "InvalidRequest",
      "WorkspaceError",
      "Conflict",
      "FetchFailed",
      "CommandFailed",
      "FreeLimitReached",
    ]),
  }),
  Schema.Struct({
    kind: Schema.Literal("stale"),
    part: ItemPart,
    current: Revision,
  }),
]);

type Failure = typeof Failure.Type;

// Error messages may contain paths, subprocess output or workspace text. Only send codes.
export const failure = Match.type<CutfacError | FreeLimitReached>().pipe(
  Match.tag("StaleRevision", ({ part, current }): Failure => ({
    kind: "stale",
    part,
    current: validRevision(current) ? current : "",
  })),
  Match.orElse((error): Failure => ({ kind: "error", code: error._tag })),
);

export function toError(frame: Failure): CutfacError | FreeLimitReached {
  if (frame.kind === "stale") return staleRevision(frame.part, frame.current);

  switch (frame.code) {
    case "NotFound":
      return new NotFound({ message: "Desktop couldn’t find this video. Check the item id." });
    case "InvalidRequest":
      return new InvalidRequest({
        message: "Check the film revision and render options, then retry.",
      });
    case "WorkspaceError":
      return new WorkspaceError({ message: "Check that Desktop can access this workspace." });
    case "Conflict":
      return new Conflict({
        message: "Check the current run and any active render before retrying.",
      });
    case "FetchFailed":
      return new FetchFailed({
        message: "Desktop couldn’t reach a required service. Retry later.",
      });
    case "CommandFailed":
      return new CommandFailed({
        message: "Desktop couldn’t render this film. Check the render status.",
      });
    case "FreeLimitReached":
      return new FreeLimitReached({
        message:
          "Cutfac’s free video limit has been reached. Edit an existing video or check the license in Desktop.",
      });
  }
}

const identity = {
  protocol: Schema.Literal("cutfac-film/1"),
  root: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  instance: Schema.String.check(Schema.isPattern(/^[a-f0-9]{24}$/)),
};

const Request = Schema.fromJsonString(Schema.Struct({ ...identity, request: DesktopRequest }));

const Response = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal("hello"), ...identity }),
    Schema.Struct({ kind: Schema.Literal("accepted") }),
    Schema.Struct({ kind: Schema.Literal("progress"), state: RenderState }),
    DesktopReply,
    Failure,
  ]),
);

const strict = { onExcessProperty: "error" } as const;

export const readRequest = Schema.decodeEffect(Request, strict);

export const writeRequest = Schema.encodeEffect(Request, strict);

export const readResponse = Schema.decodeEffect(Response, strict);

export const writeResponse = Schema.encodeEffect(Response, strict);
