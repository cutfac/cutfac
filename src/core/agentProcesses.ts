import { Context, type Effect, type Scope } from "effect";

import type { RunToken } from "./runOwnership.ts";

export class AgentProcesses extends Context.Service<
  AgentProcesses,
  {
    readonly track: (token: RunToken, pid: number) => Effect.Effect<void, never, Scope.Scope>;
    readonly owns: (token: RunToken, peer: number) => Effect.Effect<boolean>;
  }
>()("cutfac/AgentProcesses") {}
