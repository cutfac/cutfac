import { pathToFileURL } from "node:url";

import { Option, Schema } from "effect";

import type { AgentInvocation, InvocationOptions } from "./agentCommand.ts";
import {
  NOTHING,
  type ParsedLine,
  type RunEvent,
  jsonLine,
  shownText,
  textOf,
  toolDetail,
} from "./agentParse.ts";
import { MCP_READ_TOOLS, MCP_USER_ONLY_TOOLS, MCP_WRITE_TOOLS } from "./agents.ts";
import { openCodeRequest } from "./openCodeRequests.ts";

const INIT = 1;

const SESSION = 2;

const MODEL = 3;

const EFFORT = 4;

const PROMPT = 5;

const COMPACTION = { started: "running", completed: "done", failed: "failed" } as const;

const request = (
  id: number,
  method: string,
  params: Readonly<Record<string, Schema.Json | undefined>>,
) => JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";

const decodeId = Schema.decodeUnknownOption(Schema.Union([Schema.String, Schema.Finite]));

const object = Schema.decodeUnknownOption(Schema.JsonObject);

const nested = (value: Schema.JsonObject, key: string): Schema.JsonObject =>
  Option.getOrElse(object(value[key]), () => ({}));

const fail = (error: string, signedOut = false): ParsedLine => ({
  events: [],
  ended: true,
  error,
  signedOut: signedOut || undefined,
});

const send = (line: string, sessionId?: string): ParsedLine => ({
  events: [],
  sessionId,
  control: { kind: "reply", lines: [line] },
});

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

function reader(run: InvocationOptions): AgentInvocation["parse"] {
  const requestId = (id: string | number) => `acp-${run.newSessionId}-${id}`;
  const pending: string[] = [];
  const state = { session: run.sessionId, pending, last: "" };

  function flush(): RunEvent[] {
    const text = state.pending.splice(0).join("").trim();

    if (text === "") return [];
    state.last = text;

    return [{ type: "text", text }];
  }

  function prompt() {
    const images = (run.images ?? []).map((file) => ({
      type: "resource_link",
      uri: pathToFileURL(file).href,
      name: file.split(/[\\/]/).at(-1) ?? "image",
    }));

    return send(
      request(PROMPT, "session/prompt", {
        sessionId: state.session,
        prompt: [{ type: "text", text: run.prompt }, ...images],
      }),
    );
  }

  function response(
    id: number | string,
    message: Schema.JsonObject,
    root: string | undefined,
  ): ParsedLine {
    const error = nested(message, "error");
    const result = nested(message, "result");

    if (message["error"] !== undefined) {
      const reason = textOf(error, "message") ?? "OpenCode request failed";

      if (
        id === SESSION &&
        run.sessionId !== undefined &&
        /session not found|does not belong to cwd/i.test(reason)
      )
        return { ...fail(reason), sessionMissing: true };

      return fail(
        reason,
        error["code"] === -32000 || /auth(entication)? required|unauthorized|sign in/i.test(reason),
      );
    }

    switch (id) {
      case INIT: {
        if (result["protocolVersion"] !== 1 || root === undefined)
          return fail("OpenCode could not start ACP. Update OpenCode and try again.");
        const server = run.openCodeLaunch;

        const mcpServers =
          server === undefined
            ? []
            : [{ name: "cutfac", command: server.command, args: [...server.args], env: [] }];

        const method = run.sessionId === undefined ? "session/new" : "session/resume";

        return send(request(SESSION, method, { cwd: root, sessionId: run.sessionId, mcpServers }));
      }

      case SESSION: {
        state.session = run.sessionId ?? textOf(result, "sessionId");

        if (state.session === undefined || state.session === "")
          return fail("OpenCode returned no session.");

        const next =
          run.model === undefined
            ? chooseEffort()
            : send(
                request(MODEL, "session/set_config_option", {
                  sessionId: state.session,
                  configId: "model",
                  value: run.model,
                }),
              );

        return { ...next, sessionId: state.session };
      }

      case MODEL:
        return chooseEffort();
      case EFFORT:
        return prompt();
      case PROMPT: {
        const events = flush();
        const stop = textOf(result, "stopReason");

        if (stop === "cancelled") return { events, ended: true, cancelled: true };

        if (stop !== "end_turn")
          return { ...fail(`OpenCode stopped: ${stop ?? "unknown reason"}`), events };

        return { events, ended: true, reply: state.last };
      }

      default:
        return NOTHING;
    }
  }

  function chooseEffort() {
    return run.effort === undefined
      ? prompt()
      : send(
          request(EFFORT, "session/set_config_option", {
            sessionId: state.session,
            configId: "effort",
            value: run.effort,
          }),
        );
  }

  return (line, root) => {
    const decoded = jsonLine(line);

    if (Option.isNone(decoded)) return NOTHING;
    const message = decoded.value;
    const method = textOf(message, "method");
    const id = Option.getOrUndefined(decodeId(message["id"]));
    const params = nested(message, "params");

    if (id !== undefined)
      return method === undefined
        ? response(id, message, root)
        : openCodeRequest(id, method, params, root, requestId(id));

    if (method === "$/cancel_request") {
      const cancelled = Option.getOrUndefined(decodeId(params["id"]));

      return cancelled === undefined
        ? NOTHING
        : { events: [], control: { kind: "cancel", id: requestId(cancelled) } };
    }

    if (method !== "session/update" || params["sessionId"] !== state.session) return NOTHING;
    const update = nested(params, "update");
    const meta = nested(update, "_meta");

    if (meta["opencode/child-session"] !== undefined) return NOTHING;

    switch (update["sessionUpdate"]) {
      case "agent_message_chunk": {
        const content = nested(update, "content");

        if (content["type"] === "text") state.pending.push(textOf(content, "text") ?? "");

        return NOTHING;
      }

      case "tool_call": {
        const name = textOf(update, "name") ?? textOf(update, "title") ?? "OpenCode";
        const detail = Option.getOrUndefined(toolDetail(nested(update, "rawInput"), root));

        return { events: [...flush(), { type: "tool", name: shownText(name, root), detail }] };
      }

      case "session_info_update": {
        const phase = textOf(nested(meta, "opencode/compaction"), "status");

        if (phase !== "started" && phase !== "completed" && phase !== "failed") return NOTHING;

        return { events: [{ type: "compaction", state: COMPACTION[phase] }] };
      }

      default:
        return NOTHING;
    }
  };
}

export function openCodeInvocation(run: InvocationOptions): AgentInvocation {
  return {
    command: run.bin,
    args: ["acp"],
    env: { ...run.env, OPENCODE_CONFIG_CONTENT: policy(run) },
    attended: true,
    stdin: request(INIT, "initialize", {
      protocolVersion: 1,
      clientCapabilities: { elicitation: { form: {} } },
    }),
    parse: reader(run),
  };
}
