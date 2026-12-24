import { acpMcpServers, acpReader } from "./acp.ts";
import { acpInitializeLine } from "./acpSchema.ts";
import type { AgentInvocation, InvocationOptions } from "./agentCommand.ts";
import { MCP_READ_TOOLS, MCP_USER_ONLY_TOOLS, MCP_WRITE_TOOLS } from "./agents.ts";

const rule = (action: string, effect: "allow" | "deny" | "ask", resource = "*") => ({
  action,
  effect,
  resource,
});

function policy(run: InvocationOptions) {
  const importing = run.openCodeImport !== undefined;
  const writing = run.openCodeImport !== "read";
  const full = !importing && run.openCodeMode === "full";

  const tools = importing
    ? [...MCP_READ_TOOLS, ...(writing ? ["save_format"] : [])]
    : [...MCP_READ_TOOLS, ...MCP_WRITE_TOOLS];

  return JSON.stringify({
    permissions: [
      rule("*", importing ? "deny" : full ? "allow" : "ask"),
      ...["read", "glob", "grep", "skill", "question", "todowrite"].map((a) => rule(a, "allow")),
      rule("edit", writing ? "allow" : "deny"),
      rule("shell", importing ? "deny" : full ? "allow" : "ask"),
      rule("execute", "deny"),
      rule("external_directory", importing ? "deny" : full ? "allow" : "ask"),
      ...(importing
        ? [
            rule("webfetch", "allow", "https://*"),
            rule("websearch", "allow"),
            ...[".env*", "*/.env*"].map((file) => rule("read", "deny", file)),
          ]
        : []),
      ...tools.map((name) => rule("cutfac_" + name, "allow")),
      ...MCP_USER_ONLY_TOOLS.map((name) => rule("cutfac_" + name, importing ? "deny" : "ask")),
    ],
  });
}

export function openCodeInvocation(run: InvocationOptions): AgentInvocation {
  return {
    command: run.bin,
    args: ["acp"],
    env: { ...run.env, OPENCODE_CONFIG_CONTENT: policy(run) },
    attended: true,
    stdin: acpInitializeLine(),
    parse: acpReader({
      agentTitle: "OpenCode",
      newSessionId: run.newSessionId,
      sessionId: run.sessionId,
      prompt: run.prompt,
      model: run.model,
      effort: run.effort,
      preparedImages: run.preparedImages,
      mcpServers: acpMcpServers(run.openCodeLaunch),
      disallowAlways: (call) => call.name === undefined || call.name.startsWith("cutfac_"),
    }),
  };
}
