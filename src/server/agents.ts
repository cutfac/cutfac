import { Effect, Exit, Ref, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import {
  PermissionChoice,
  agentPermissions,
  setAgentPermissions,
} from "../core/agentPermissions.ts";
import { type CliEntry, agentStatus, connectAgent, mcpLaunch } from "../core/agents.ts";
import { updateAgent } from "../core/agentVersion.ts";
import { InvalidRequest } from "../core/errors.ts";
import {
  McpDecision,
  McpPluginDecision,
  decideMcpPlugin,
  decideMcpServer,
  mcpServersStatus,
} from "../core/mcpApprovals.ts";
import { AgentName } from "../core/schema.ts";
import { Workspace, type WorkspaceService } from "../core/workspace.ts";
import { trustStatus, trustWorkspace } from "../core/workspaceTrust.ts";
import { json } from "./respond.ts";

const AgentBody = Schema.Struct({ agent: AgentName });

const TrustBody = Schema.Struct({ fingerprint: Schema.NonEmptyString });

/** The agent a run uses when the request does not name one. */
export const defaultAgent = (ws: WorkspaceService): AgentName =>
  ws.config.agent.default === "queue" ? "claude" : ws.config.agent.default;

/** How agents launch this workspace's MCP server. `instead` says what to do when that is unknown. */
export const ownLaunch = Effect.fnUntraced(function* (cli: CliEntry | undefined, instead: string) {
  const ws = yield* Workspace;

  if (cli === undefined) {
    return yield* new InvalidRequest({
      message: `This server does not know how it was launched; ${instead}`,
    });
  }

  return mcpLaunch(cli, ws.root);
});

const AGENT_STATUS_TTL = "60 seconds";

const INCOMPLETE_AGENT_STATUS_TTL = "5 seconds";

const AgentsQuery = Schema.Struct({ fresh: Schema.optionalKey(Schema.String) });

const makeProbe = () =>
  Effect.cachedWithTTL(agentStatus(), (exit) => {
    if (Exit.isFailure(exit)) return 0;

    return exit.value.some((agent) => agent.installed && agent.version === undefined)
      ? INCOMPLETE_AGENT_STATUS_TTL
      : AGENT_STATUS_TTL;
  });

export const agentRoutes = (cli: CliEntry | undefined) =>
  HttpRouter.addAll(
    Effect.gen(function* () {
      const probe = yield* Ref.make(yield* makeProbe());

      const status = {
        read: Effect.flatMap(Ref.get(probe), (current) => current),
        invalidate: Effect.flatMap(makeProbe(), (fresh) => Ref.set(probe, fresh)),
      };

      return [
        json(
          "GET",
          "/api/agents",
          Effect.gen(function* () {
            const { fresh } = yield* HttpServerRequest.schemaSearchParams(AgentsQuery);

            if (fresh === "1" || fresh === "true") yield* status.invalidate;

            return yield* status.read;
          }),
        ),
        json(
          "POST",
          "/api/agents/update",
          Effect.gen(function* () {
            const { agent } = yield* HttpServerRequest.schemaBodyJson(AgentBody);

            yield* updateAgent(agent).pipe(Effect.ensuring(status.invalidate));

            return yield* status.read;
          }),
        ),
        json("GET", "/api/trust", trustStatus()),
        json(
          "POST",
          "/api/trust",
          Effect.flatMap(HttpServerRequest.schemaBodyJson(TrustBody), (body) =>
            trustWorkspace(body.fingerprint),
          ),
        ),
        json("GET", "/api/agent-permissions", agentPermissions()),
        json(
          "POST",
          "/api/agent-permissions",
          Effect.flatMap(HttpServerRequest.schemaBodyJson(PermissionChoice), setAgentPermissions),
        ),
        json("GET", "/api/mcp-servers", mcpServersStatus()),
        json(
          "POST",
          "/api/mcp-servers",
          Effect.flatMap(HttpServerRequest.schemaBodyJson(McpDecision), decideMcpServer),
        ),
        json(
          "POST",
          "/api/mcp-plugins",
          Effect.flatMap(HttpServerRequest.schemaBodyJson(McpPluginDecision), decideMcpPlugin),
        ),
        json(
          "POST",
          "/api/agents/connect",
          Effect.gen(function* () {
            const { agent } = yield* HttpServerRequest.schemaBodyJson(AgentBody);
            const server = yield* ownLaunch(cli, "run `cutfac agent-setup --connect` instead");

            return yield* Effect.ensuring(connectAgent(agent, server), status.invalidate);
          }),
        ),
      ];
    }),
  );
