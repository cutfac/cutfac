import type { AgentChoice, AgentStatus } from "../api.ts";
import { agentInstalled } from "../hooks.ts";

export function preferredAgent(
  preferred: AgentChoice | undefined,
  statuses: ReadonlyArray<AgentStatus> | undefined,
): AgentChoice {
  if (preferred === undefined) return "queue";

  if (statuses === undefined) return preferred;

  if (preferred === "antigravity")
    return statuses.some((s) => s.agent === preferred && s.installed && !s.outdated)
      ? preferred
      : "queue";

  if (preferred === "queue" || agentInstalled(statuses, preferred)) return preferred;

  return statuses.find((status) => status.installed)?.agent ?? "queue";
}
