import { Effect, Option } from "effect";

import type { AgentInvocation } from "../src/core/agentCommand.ts";
import { NOTHING, jsonLine, textOf } from "../src/core/agentParse.ts";
import {
  CODEX_INITIALIZE,
  DELETE,
  INITIALIZE,
  decodeRequestId,
  objectOf,
  reply,
} from "../src/core/codexProtocol.ts";
import type { AgentName } from "../src/core/schema.ts";
import { runTurn } from "./checkTurn.ts";

/**
 * `codex app-server` asked to delete one thread: the connection opens, the request follows, and
 * its answer ends the run.
 */
export function codexForget(bin: string, threadId: string): AgentInvocation {
  return {
    command: bin,
    args: ["app-server"],
    stdin: CODEX_INITIALIZE,
    attended: true,
    parse: (text) => {
      const message = Option.getOrUndefined(jsonLine(text));

      if (message === undefined || textOf(message, "method") !== undefined) return NOTHING;
      const id = Option.getOrUndefined(decodeRequestId(message["id"]));
      const error = objectOf(message, "error");

      if (error !== undefined) {
        return { events: [], error: textOf(error, "message") ?? "Codex failed", ended: true };
      }

      if (id === INITIALIZE) {
        return {
          events: [],
          control: reply(
            { method: "initialized" },
            { id: DELETE, method: "thread/delete", params: { threadId } },
          ),
        };
      }

      return id === DELETE ? { events: [], ended: true } : NOTHING;
    },
  };
}

/**
 * Removes the conversation a check made from the agent's own list, where it would stay among the
 * user's. Codex shows every thread in its apps; Claude Code keeps a throwaway folder's out of sight.
 */
export const forgetSession = Effect.fnUntraced(function* (
  agent: AgentName,
  bin: string,
  sessionId: string | undefined,
  cwd: string,
  log: (message: string) => Effect.Effect<void>,
) {
  if (agent !== "codex" || sessionId === undefined) return;

  const output = yield* runTurn(codexForget(bin, sessionId), cwd);
  const problem = output.timedOut ? "Codex did not answer" : output.reading.error;

  yield* log(
    problem === undefined
      ? "  removed the check's conversation from Codex"
      : `  the check's conversation stays in Codex: ${problem}`,
  );
});
