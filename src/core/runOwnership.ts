import { Effect, Predicate, Schema } from "effect";

import type { AgentRun } from "./schema.ts";

/** Which run an MCP server may write for. */
export const RunToken = Schema.Struct({
  item: Schema.String,
  request: Schema.String,
  run: Schema.String,
});

export type RunToken = typeof RunToken.Type;

export const RunTokenJson = Schema.fromJsonString(RunToken);

/** Whether the process with `pid` is alive. */
export const processAlive = (pid: number): Effect.Effect<boolean> =>
  Effect.try(() => process.kill(pid, 0)).pipe(
    Effect.match({
      onSuccess: () => true,
      // Someone else's process is still a live one.
      onFailure: ({ cause }) =>
        cause instanceof Error && Predicate.hasProperty(cause, "code") && cause.code === "EPERM",
    }),
  );

/** Whether a run is still working: its status is running and its host, if recorded, is alive. */
export const runIsLive = (run: AgentRun | undefined): Effect.Effect<boolean> => {
  if (run?.status !== "running") return Effect.succeed(false);

  const { host } = run;

  return host === undefined ? Effect.succeed(true) : processAlive(host);
};
