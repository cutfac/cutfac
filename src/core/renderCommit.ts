import { Effect, Option } from "effect";

import type { Conflict, WorkspaceError } from "./errors.ts";
import type { ExportStopped, RenderState } from "./renderState.ts";
import type { Workspace } from "./workspace.ts";

export type Ended = Pick<RenderState, "status" | "code" | "output" | "digest" | "reuse" | "mixed">;

export interface ExportOutcome {
  readonly encoded: number;
  readonly reused: number;
  readonly mixed: boolean;
  readonly delivered: Option.Option<{ readonly digest: string; readonly output: string }>;
}

export type RenderCheck = Effect.Effect<void, Conflict | WorkspaceError | ExportStopped, Workspace>;

/** What a render checks right before publishing its output, and records once it has. */
export interface RenderCommit {
  readonly check: RenderCheck;
  readonly committed: Effect.Effect<void>;
  /** Adds a line to the render's log, for what went wrong after the output was published. */
  readonly warn: (line: string) => Effect.Effect<void>;
}

export const completed = (code: number): Ended => ({
  status: code === 0 ? "done" : "failed",
  code,
});

export const exported = ({ encoded, reused, mixed, delivered }: ExportOutcome): Ended => ({
  ...completed(0),
  reuse: { encoded, reused },
  mixed,
  ...Option.getOrUndefined(delivered),
});

/**
 * Publishing the output decides how a render ended. Cancellation can still land during `check`;
 * once `move` starts, it and the receipt `committed` finish together.
 */
export const commitRender = <A, E, R, E2, R2>(
  check: Effect.Effect<void, E, R>,
  move: Effect.Effect<A, E2, R2>,
  committed: Effect.Effect<void>,
) =>
  Effect.uninterruptible(
    Effect.andThen(
      Effect.interruptible(check),
      Effect.tap(move, () => committed),
    ),
  );
