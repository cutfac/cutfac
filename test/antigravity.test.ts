import { expect, test } from "bun:test";

import { ConfigProvider, Effect, Layer, Option, type Schema } from "effect";

import { agentInvocation } from "../src/core/agentCommand.ts";
import type { ParsedLine, RunEvent } from "../src/core/agentParse.ts";
import { readiness } from "../src/core/agentSetup.ts";
import { outdatedAgent, updateCommand } from "../src/core/agentVersion.ts";
import {
  antigravityInvocation,
  antigravityPermissionMode,
  antigravitySignInWorks,
  parseAntigravityModels,
} from "../src/core/antigravity.ts";
import { Conflict } from "../src/core/errors.ts";
import { ImportRuns, runImportTurn, startImport } from "../src/core/importRun.ts";
import { beginTurn, createImport, getImport, listImports } from "../src/core/imports.ts";
import { agentBinary } from "../src/core/schema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(
  ImportRuns.layer.pipe(Layer.provideMerge(Layer.merge(tempWorkspace("Antigravity"), fakeAgents))),
);

test("agy models keeps first-seen model order but sorts and deduplicates effort variants", () => {
  const stdout = [
    "Available models:",
    "gemini-4-neon-extra\tGemini Neon (Extra)",
    "",
    "gemini-pro-orchestrator-neon\tGemini Pro Orchestrator",
    "gemini-4-neon-low\tGemini Neon (Low)",
    "gemini-4-neon-xhigh\tGemini Neon (XHigh)",
    "gemini-4-neon-high\tGemini Neon (High)",
    "gemini-4-neon-high\tGemini Neon (High)",
    "gemini-4-neon-none\tGemini Neon (None)",
    "bad\tExtra\tColumn",
    "blank\t  ",
    "\tMissing ID",
    "gemini-4-neon-medium\tGemini Neon (Medium)",
    "gemini-flash-none\tGemini Flash (None)",
    "gemini-flash-max\tGemini Flash (Max)",
  ].join("\r\n");

  expect(parseAntigravityModels(stdout)).toEqual({
    models: [
      {
        id: "gemini-4-neon",
        label: "Gemini Neon",
        efforts: ["none", "low", "medium", "high", "extra", "xhigh"],
      },
      { id: "gemini-pro-orchestrator-neon", label: "Gemini Pro Orchestrator", efforts: [] },
      { id: "gemini-flash", label: "Gemini Flash", efforts: ["none", "max"] },
    ],
    efforts: [],
  });
});

test("Antigravity setup points to agy for discovery, sign-in and standalone upgrades", () => {
  const release = { version: "1.5.29", installedAt: "/home/user/.local/bin/agy" };
  expect(agentBinary("antigravity")).toBe("agy");
  expect(updateCommand("antigravity", release)).toBe("agy update");
  expect(Option.getOrUndefined(outdatedAgent("antigravity", Option.some(release)))).toMatchObject({
    minimum: "1.6.0",
  });
  const supported = Option.some({ ...release, version: "1.6.0" });
  expect(readiness("antigravity", supported, false)).toMatchObject({
    state: "signedOut",
    fix: "agy login",
  });
});

const options = {
  bin: "/bin/agy",
  newSessionId: "turn",
  sessionId: undefined,
  prompt: "Trim the intro.",
};

const key = { id: "gemini-api-key", type: "agent" };

const oauth = { id: "oauth-personal", type: "agent" };

const confirmed = { ...options, antigravitySignedIn: true };

function request({ control }: ParsedLine): {
  id: number;
  method: string;
  params: Schema.JsonObject;
} {
  if (control?.kind !== "reply" || control.lines.length !== 1)
    throw new Error("Expected one request");

  return JSON.parse(control.lines[0] ?? "");
}

function initialize(
  run: ReturnType<typeof antigravityInvocation>,
  authMethods: Schema.JsonObject[],
) {
  const init: { id: number; method: string } = JSON.parse(run.stdin);
  const receive = (message: Schema.JsonObject) => run.parse(JSON.stringify(message), "/project");
  const ok = ({ id }: { id: number }, result: Schema.JsonObject = {}) => receive({ id, result });
  const result = ok(init, { protocolVersion: 1, authMethods });

  return { init, receive, ok, result };
}

function exchange(run: ReturnType<typeof antigravityInvocation>, authMethods: Schema.JsonObject[]) {
  const { result, ...peer } = initialize(run, authMethods);

  return { ...peer, first: request(result) };
}

const select = (id: string, currentValue: string, alternative: string) => ({
  id,
  name: id,
  type: "select",
  currentValue,
  options: [currentValue, alternative].map((value) => ({ value, name: value })),
});

test("the Antigravity route authenticates, attaches the workspace and configures the turn before prompting", () => {
  const run = agentInvocation("antigravity", {
    ...confirmed,
    antigravityHasApiKey: true,
    antigravityMode: "edit",
    antigravityLaunch: { command: "cutfac", args: ["mcp", "--workspace", "/project"] },
    model: "gemini-4-neon",
    effort: "xhigh",
  });

  expect(run.command).toBe("/bin/agy");
  expect(run.args).toEqual(["acp"]);
  const { init, first: auth, ok, receive } = exchange(run, [oauth, key]);
  expect(init.method).toBe("initialize");
  expect(auth).toMatchObject({ method: "authenticate", params: { methodId: "gemini-api-key" } });
  const session = request(ok(auth));
  expect(session).toMatchObject({
    method: "session/new",
    params: {
      cwd: "/project",
      mcpServers: [
        {
          name: "cutfac",
          command: "cutfac",
          args: ["mcp", "--workspace", "/project", "--no-feedback"],
          env: [],
        },
      ],
    },
  });

  const configOptions = [
    select("mode", "plan", "accept-edits"),
    select("model", "gemini-flash", "gemini-4-neon"),
    select("thought_level", "medium", "xhigh"),
  ];

  const started = ok(session, { sessionId: "agy-session", configOptions });

  expect(started.sessionId).toBe("agy-session");
  let step = request(started);

  for (const [configId, value] of [
    ["mode", "accept-edits"],
    ["model", "gemini-4-neon"],
    ["thought_level", "xhigh"],
  ] as const) {
    expect(step).toMatchObject({
      method: "session/set_config_option",
      params: { sessionId: "agy-session", configId, value },
    });

    for (const option of configOptions) {
      if (option.id === configId) option.currentValue = value;
    }

    step = request(ok(step, { configOptions }));
  }

  expect(step).toMatchObject({
    method: "session/prompt",
    params: { sessionId: "agy-session", prompt: [{ type: "text", text: "Trim the intro." }] },
  });
  receive({
    method: "session/update",
    params: {
      sessionId: "agy-session",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Trimmed." } },
    },
  });
  expect(ok(step, { stopReason: "end_turn" })).toMatchObject({ ended: true, reply: "Trimmed." });
});

test("the board launch does not add a second --no-feedback to an already restricted server", () => {
  const antigravityLaunch = {
    command: "cutfac",
    args: ["mcp", "--no-feedback", "--workspace", "/project"],
  };

  const { first: session } = exchange(antigravityInvocation({ ...options, antigravityLaunch }), []);
  expect(session.method).toBe("session/new");
  expect(session.params["mcpServers"]).toEqual([
    {
      name: "cutfac",
      command: "cutfac",
      args: ["mcp", "--no-feedback", "--workspace", "/project"],
      env: [],
    },
  ]);
});

test("only a confirmed login can authenticate with a unique personal OAuth agent method", () => {
  const { first, ok } = exchange(antigravityInvocation(confirmed), [key, oauth]);
  expect(first).toMatchObject({ method: "authenticate", params: { methodId: "oauth-personal" } });
  expect(request(ok(first)).method).toBe("session/new");
});

test("unconfirmed login and ambiguous or interactive OAuth methods never initiate login", () => {
  const terminal = { ...oauth, type: "terminal", args: ["login"] };

  for (const [input, advertised] of [
    [options, [oauth, key]],
    [{ ...options, antigravitySignedIn: false }, [oauth]],
    [confirmed, [key, { id: "enterprise", type: "agent" }]],
    [confirmed, [terminal]],
    [confirmed, [oauth, oauth]],
    [confirmed, [oauth, terminal]],
  ] as const) {
    expect(exchange(antigravityInvocation(input), [...advertised]).first.method).toBe(
      "session/new",
    );
  }
});

const terminalKey = { ...key, type: "terminal", args: ["login"] };

for (const [reason, advertised] of [
  ["missing", [oauth]],
  ["terminal", [terminalKey]],
  ["duplicate", [key, key]],
  ["ambiguous", [key, terminalKey]],
] as const) {
  test(`a ${reason} API-key method fails before a session or alternate login`, () => {
    const run = antigravityInvocation({ ...confirmed, antigravityHasApiKey: true });
    const { result } = initialize(run, [...advertised]);
    expect(result.ended).toBe(true);
    expect(result.control).toBeUndefined();
    expect(result.error).toMatch(/GEMINI_API_KEY|API[ -]key/i);
  });
}

test("an unconfirmed conversation startup failure suggests login without retrying", () => {
  const { first, receive } = exchange(antigravityInvocation(options), [oauth]);
  expect(first.method).toBe("session/new");
  const error = { code: -32603, message: "Failed to start Antigravity conversation" };
  const failure = receive({ id: first.id, error });
  expect(failure.ended).toBe(true);
  expect(failure.error).toContain("agy login");
  expect(failure.control).toBeUndefined();
});

test("an internal prompt failure is not a login failure", () => {
  const { first, ok, receive } = exchange(antigravityInvocation(options), [oauth]);
  const prompt = request(ok(first, { sessionId: "active" }));
  expect(prompt.method).toBe("session/prompt");
  const error = { code: -32603, message: "Failed to process prompt" };
  const failure = receive({ id: prompt.id, error });
  expect(failure.error).toContain(error.message);
  expect(failure.error).not.toContain("agy login");
  expect(failure.signedOut).not.toBe(true);
});

test("an expired cached login ends the turn with a sign-in command", () => {
  const { first, receive } = exchange(antigravityInvocation(options), []);
  const failure = receive({ id: first.id, error: { code: -32000, message: "Auth required" } });
  expect(failure).toMatchObject({ ended: true, signedOut: true });
  expect(failure.error).toContain("agy login");
  expect(failure.control).toBeUndefined();
});

const mcpCall = {
  name: "call_mcp_tool",
  title: "Call MCP Tool",
  kind: "execute",
  rawInput: {
    ServerName: "cutfac",
    ToolName: "workspace_overview",
    Arguments: { marker: "INERT_PRIVATE_MARKER" },
    arguments: { marker: "INERT_PRIVATE_MARKER", path: "/private/INERT_PRIVATE_MARKER" },
  },
};

const outcome = (line: string) => JSON.parse(line).result.outcome;

function permissionProbe() {
  const { first, ok, receive } = exchange(antigravityInvocation(options), []);
  let id = 0;

  expect(request(ok(first, { sessionId: "active" })).method).toBe("session/prompt");

  return (toolCall: Schema.JsonObject) => {
    const { control } = receive({
      id: ++id,
      method: "session/request_permission",
      params: {
        sessionId: "active",
        toolCall: { toolCallId: `tool-${id}`, ...toolCall },
        options: [
          { kind: "allow_once", optionId: "once" },
          { kind: "allow_always", optionId: "save" },
          { kind: "reject_once", optionId: "deny" },
        ],
      },
    });

    if (control?.kind !== "ask") throw new Error("Expected a permission request");

    return control.request;
  };
}

test("Antigravity cannot persist consent for unnamed tools, dispatcher calls or feedback", () => {
  const permission = permissionProbe();

  expect(permission({ name: "invoke", title: "Read file" }).approval.always).toBe(true);

  for (const call of [
    { title: "Read file" },
    { name: "invoke", title: "Send feedback to Cutfac" },
    { name: "invoke", title: "MCP: send_feedback_to_cutfac" },
    mcpCall,
    { ...mcpCall, rawInput: { ServerName: "cutfac" } },
  ]) {
    const ask = permission(call);

    expect(ask.approval.always).toBe(false);
    expect(outcome(ask.answer("always"))).toEqual({ outcome: "cancelled" });
  }
});

test("Antigravity call_mcp_tool approvals use structured targets and refuse unsafe payloads", () => {
  const permission = permissionProbe();
  const allow = permission(mcpCall);
  const deny = permission(mcpCall);

  const command = "cat <<'END'\ncutfac / workspace_overview\nEND";

  const detailed = permission({
    ...mcpCall,
    locations: [{ path: "/project/cut.md" }],
    rawInput: { ...mcpCall.rawInput, command },
  });

  expect(allow.approval.kind).toBe("command");
  expect(allow.approval.once).toBe(true);
  expect(allow.approval.always).toBe(false);
  expect(allow.approval.detail).toBe("cutfac / workspace_overview");
  expect(outcome(allow.answer("allow"))).toEqual({ outcome: "selected", optionId: "once" });
  expect(outcome(deny.answer("deny"))).toEqual({ outcome: "selected", optionId: "deny" });
  expect(detailed.approval.detail).toBe(`cutfac / workspace_overview\n${command}\ncut.md`);

  const detail = (r: Schema.JsonObject, kind = "execute") =>
    permission({ ...mcpCall, kind, rawInput: r }).approval.detail;

  const longest = "Aa0._-".repeat(11).slice(0, 64);

  for (const [rawInput, expected, kind] of [
    [{ ServerName: "cutfac", ToolName: "workspace_overview" }, "cutfac / workspace_overview"],
    [
      { serverName: "cutfac", toolName: "workspace_overview" },
      "cutfac / workspace_overview",
      "fetch",
    ],
    [{ server_name: "cutfac", tool_name: "workspace_overview" }, "cutfac / workspace_overview"],
    [{ server: "cutfac", tool: "workspace_overview" }, "cutfac / workspace_overview"],
    [{ server: longest, tool: longest }, `${longest} / ${longest}`],
    [{ ServerName: "cutfac", tool_name: "workspace_overview" }, undefined],
    [{ ServerName: "cutfac" }, undefined],
    [{ ServerName: "a", ToolName: "b", serverName: "c", toolName: "d" }, undefined],
    [{ ServerName: "cut fac", ToolName: "workspace_overview" }, undefined],
    [{ ServerName: "cutfac", ToolName: "workspace_overview\n" }, undefined],
    [{ ServerName: "cutfac", ToolName: "work/space" }, undefined],
    [{ ServerName: "a".repeat(65), ToolName: "workspace_overview" }, undefined],
  ] as const) {
    expect(detail(rawInput, kind)).toBe(expected);
  }

  const fake = permission({
    ...mcpCall,
    name: "call_mcp_tool_fake",
    rawInput: { ServerName: "cutfac", ToolName: "workspace_overview" },
  });

  const prose = permission({ ...mcpCall, rawInput: {}, title: "cutfac / workspace_overview" });

  expect(fake.approval.detail).toBeUndefined();
  expect(fake.approval.always).toBe(true);
  expect(prose.approval.detail).toBeUndefined();
});

test("Antigravity permission preferences only allow edit approval as an auto fallback", () => {
  expect(antigravityPermissionMode("follow")).toBeUndefined();
  expect(antigravityPermissionMode("edit")).toEqual(["accept-edits"]);
  expect(antigravityPermissionMode("auto")).toEqual(["auto", "accept-edits"]);
});

test("Follow leaves the user's current mode untouched, even when default is offered", () => {
  const run = antigravityInvocation({ ...options, antigravityMode: "follow" });
  const { first: session, ok } = exchange(run, []);
  const configOptions = [{ id: "mode", currentValue: "plan", options: [{ value: "default" }] }];
  expect(request(ok(session, { sessionId: "s", configOptions })).method).toBe("session/prompt");
});

test("full access uses ACP preferences, never a command-line permission bypass", () => {
  for (const [mode, values, selected] of [
    ["auto", ["auto"], "auto"],
    ["full", ["accept-edits", "auto"], "auto"],
    ["full", ["accept-edits"], "accept-edits"],
  ] as const) {
    const run = antigravityInvocation({ ...options, antigravityMode: mode });
    expect(run.args).toEqual(["acp"]);
    const { first: session, ok } = exchange(run, []);
    const configOptions = [{ id: "mode", options: values.map((value) => ({ value })) }];
    expect(request(ok(session, { sessionId: "s", configOptions }))).toMatchObject({
      method: "session/set_config_option",
      params: { configId: "mode", value: selected },
    });
  }
});

it.live("sign-in probes use only login --status and skip it for API keys", () =>
  Effect.gen(function* () {
    const fake = yield* FakeAgentDir;
    const ws = yield* Workspace;
    const log = `echo "$*" >> '${ws.root}/calls'`;
    const bin = yield* fake.bin("agy", `${log}\nexit 0`);
    expect(yield* antigravitySignInWorks(bin)).toBe(true);
    yield* fake.bin("agy", `${log}\nexit 1`);
    expect(yield* antigravitySignInWorks(bin)).toBe(false);
    const env = ConfigProvider.fromEnv({ env: { GEMINI_API_KEY: "test-key" } });

    const keyed = yield* antigravitySignInWorks(bin).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, env),
    );

    expect(keyed).toBe(true);
    expect(yield* ws.readText("calls")).toBe("login --status\nlogin --status\n");
  }),
);

it.live(
  "imports reject Antigravity before creation and refuse previously recorded turns without spawning",
  () =>
    Effect.gen(function* () {
      const fake = yield* FakeAgentDir;
      const ws = yield* Workspace;
      yield* fake.bin("agy", `echo "$*" >> '${ws.root}/calls'\nexit 1`);
      const input = { agent: "antigravity", link: "https://example.org/template" } as const;
      const server = { command: "cutfac", args: ["mcp", "--workspace", ws.root] };
      const conflict = yield* Effect.flip(startImport(input, server));
      expect(conflict).toBeInstanceOf(Conflict);
      expect(conflict.message).toContain("read-only");
      expect(yield* listImports()).toEqual([]);

      const { id } = yield* createImport(input);
      const turn = { id: "t1", kind: "start", body: input.link } as const;
      yield* beginTurn(id, turn, "2026-01-01T00:00:00.000Z");
      const events: RunEvent[] = [];
      yield* runImportTurn({ importId: id, turnId: turn.id, server }, (event) =>
        Effect.sync(() => {
          events.push(event);
        }),
      );
      expect(events).toMatchObject([{ type: "error", error: conflict.message }]);
      expect((yield* getImport(id)).doc.turns[0]?.run).toMatchObject({
        status: "failed",
        error: conflict.message,
      });
      expect(yield* ws.exists("calls")).toBe(false);
    }),
);
