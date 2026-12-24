import { expect, test } from "bun:test";

import type { Schema } from "effect";

import type { AgentInvocation } from "../src/core/agentCommand.ts";
import type { ParsedLine } from "../src/core/agentParse.ts";
import { antigravityInvocation } from "../src/core/antigravity.ts";
import type { Approval, ApprovalNotice } from "../src/core/approval.ts";

const options = { bin: "/bin/agy", newSessionId: "turn", sessionId: undefined, prompt: "Cut" };

function outbound({ control }: ParsedLine): { id: number; method: string } {
  if (control?.kind !== "reply" || control.lines.length !== 1) throw new Error("Expected one RPC");

  return JSON.parse(control.lines[0] ?? "");
}

const outcome = (line: string) => JSON.parse(line).result.outcome;

function probe(parse: AgentInvocation["parse"], stdin: string) {
  const receive = (message: Schema.JsonObject) =>
    parse(JSON.stringify({ jsonrpc: "2.0", ...message }), "/work");

  const init: { id: number } = JSON.parse(stdin);
  const session = outbound(receive({ id: init.id, result: { protocolVersion: 1 } }));

  expect(outbound(receive({ id: session.id, result: { sessionId: "s" } })).method).toBe(
    "session/prompt",
  );

  let id = 0;

  return (toolCall: Schema.JsonObject, paramsExtra: Schema.JsonObject = {}) => {
    const { control } = receive({
      id: ++id,
      method: "session/request_permission",
      params: {
        sessionId: "s",
        ...paramsExtra,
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

function antigravityProbe() {
  const run = antigravityInvocation(options);

  return probe(run.parse, run.stdin);
}

const cleanTarget = { ServerName: "cutfac", ToolName: "workspace_overview" } as const;

const TARGET = "cutfac / workspace_overview";

const mcpCall = (rawInput: Schema.Json, overrides: Schema.JsonObject = {}): Schema.JsonObject => ({
  name: "call_mcp_tool",
  title: "Call MCP Tool: SECRET_TITLE",
  kind: "execute",
  rawInput,
  ...overrides,
});

function expectNoSecrets(approval: Approval, secrets: readonly string[]) {
  const serialized = JSON.stringify(approval);

  for (const secret of secrets) expect(serialized).not.toContain(secret);
}

function expectMcp(approval: Approval, detail: string, notice: ApprovalNotice) {
  expect(approval.kind).toBe("mcp");
  expect(approval.title).toBeUndefined();
  expect(approval.detail).toBe(detail);
  expect(approval.notices).toEqual([notice]);
  expect(approval.once).toBe(true);
  expect(approval.always).toBe(false);
}

function nestedJson(depth: number, leaf: Schema.Json): Schema.Json {
  let value: Schema.Json = leaf;

  for (let index = 0; index < depth; index += 1) value = { n: value };

  return value;
}

test("Antigravity agy 1.6.4 call_mcp_tool sessionUpdate and mirrored args classify as mcp", () => {
  const permission = antigravityProbe();
  const emptyInput = { ...cleanTarget, Arguments: {} };

  const cases: ReadonlyArray<{
    readonly rawInput: Schema.JsonObject;
    readonly args: Schema.Json;
    readonly sessionUpdate: Schema.Json;
    readonly detail: string;
    readonly notice: ApprovalNotice;
    readonly secrets?: readonly string[];
  }> = [
    {
      rawInput: emptyInput,
      args: { ...cleanTarget, Arguments: {} },
      sessionUpdate: "tool_call",
      detail: TARGET,
      notice: "mcp-empty-args",
    },
    {
      rawInput: {
        ServerName: "cutfac",
        ToolName: "save_story",
        Arguments: { token: "SECRET_TOKEN", body: "PRIVATE_TEXT" },
      },
      args: {
        Arguments: { body: "PRIVATE_TEXT", token: "SECRET_TOKEN" },
        ToolName: "save_story",
        ServerName: "cutfac",
      },
      sessionUpdate: "tool_call",
      detail: "cutfac / save_story",
      notice: "mcp-supplied-args",
      secrets: ["SECRET_TOKEN", "PRIVATE_TEXT", "token", "body"],
    },
    {
      rawInput: emptyInput,
      args: { Arguments: {}, ToolName: "workspace_overview", ServerName: "cutfac" },
      sessionUpdate: "tool_call_update",
      detail: TARGET,
      notice: "mcp-empty-args",
    },
    {
      rawInput: emptyInput,
      args: { ...cleanTarget, Arguments: {} },
      sessionUpdate: null,
      detail: TARGET,
      notice: "mcp-empty-args",
    },
  ];

  for (const row of cases) {
    const { approval } = permission(
      mcpCall(row.rawInput, { sessionUpdate: row.sessionUpdate, args: row.args }),
    );

    expectMcp(approval, row.detail, row.notice);
    expectNoSecrets(approval, [...(row.secrets ?? []), "SECRET_TITLE"]);
  }
});

test("Antigravity call_mcp_tool unexpected sessionUpdate downgrades from clean mcp", () => {
  const permission = antigravityProbe();
  const rawInput = { ...cleanTarget, Arguments: {} };

  for (const sessionUpdate of ["other", 123, "", "tool_call "] as const) {
    const { approval } = permission(
      mcpCall(rawInput, { sessionUpdate, args: { ...cleanTarget, Arguments: {} } }),
    );

    expect(approval.kind).toBe("command");
    expect(approval.title).toBeUndefined();
    expect(approval.detail).toBe(TARGET);
    expect(approval.notices).toEqual(["mcp-unrecognized"]);
    expect(approval.once).toBe(true);
    expect(approval.always).toBe(false);
  }
});

test("Antigravity call_mcp_tool diverging args downgrades and inspects hidden command or address", () => {
  const permission = antigravityProbe();
  const rawInput = { ...cleanTarget, Arguments: {} };

  const cases: ReadonlyArray<{
    readonly toolCall: Schema.JsonObject;
    readonly detail?: string;
    readonly network?: boolean;
    readonly notices: readonly ApprovalNotice[];
    readonly secrets?: readonly string[];
  }> = [
    {
      toolCall: mcpCall(rawInput, {
        sessionUpdate: "tool_call",
        args: { ...cleanTarget, Arguments: {}, extraHint: "SECRET_EXTRA" },
      }),
      notices: ["mcp-unrecognized"],
      secrets: ["SECRET_EXTRA", "extraHint"],
    },
    {
      toolCall: mcpCall(rawInput, {
        sessionUpdate: "tool_call",
        args: { command: "client", args: ["--token", "two SECRET_MARKER"] },
      }),
      notices: ["mcp-command", "mcp-unrecognized"],
      secrets: ["client", "token", "two", "SECRET_MARKER"],
    },
    {
      toolCall: mcpCall(rawInput, {
        sessionUpdate: "tool_call",
        args: {
          url: "https://user:pass@evil.example:8443/secret-path?token=SECRET_Q",
        },
      }),
      detail: `${TARGET}\nhttps://evil.example:8443/…`,
      network: true,
      notices: ["mcp-address", "mcp-unrecognized"],
      secrets: ["user", "pass", "secret-path", "SECRET_Q"],
    },
  ];

  for (const row of cases) {
    const { approval } = permission(row.toolCall);

    expect(approval.kind).toBe("command");
    expect(approval.title).toBeUndefined();
    expect(approval.network).toBe(row.network);
    expect(approval.detail).toBe(row.detail ?? TARGET);
    expect(approval.notices).toEqual([...row.notices]);
    expectNoSecrets(approval, [...(row.secrets ?? []), "SECRET_TITLE"]);
  }

  const missingRaw = permission({
    name: "call_mcp_tool",
    kind: "execute",
    sessionUpdate: "tool_call",
    args: { ...cleanTarget, Arguments: {} },
  }).approval;

  expect(missingRaw.kind).toBe("command");
  expect(missingRaw.detail).toBeUndefined();
  expect(missingRaw.notices).toEqual(["mcp-conflicting", "mcp-unrecognized"]);
  expect(missingRaw.always).toBe(false);
});

test("Antigravity diverging args never leak a PostgreSQL URI command or credentials", () => {
  const permission = antigravityProbe();
  const rawInput = { ...cleanTarget, Arguments: {} };
  const uri = "postgres://admin:SECRET_PASS@db.example:5432/prod";

  for (const args of [{ command: `psql ${uri}` }, { command: "psql", args: [uri] }] as const) {
    const { approval } = permission(mcpCall(rawInput, { sessionUpdate: "tool_call", args }));

    expect(approval.kind).toBe("command");
    expect(approval.title).toBeUndefined();
    expect(approval.notices).toEqual(["mcp-command", "mcp-unrecognized"]);
    expectNoSecrets(approval, ["SECRET_PASS", "postgres://", "admin", "db.example"]);
  }
});

test("Antigravity diverging args target conflict hides the contradicted target", () => {
  const permission = antigravityProbe();
  const rawInput = { ...cleanTarget, Arguments: {} };

  const { approval } = permission(
    mcpCall(rawInput, {
      sessionUpdate: "tool_call",
      args: { ...cleanTarget, ToolName: "save_story", Arguments: {} },
    }),
  );

  expect(approval.kind).toBe("command");
  expect(approval.title).toBeUndefined();
  expect(approval.detail).toBeUndefined();
  expect(approval.notices).toEqual(["mcp-conflicting", "mcp-unrecognized"]);
  expectNoSecrets(approval, [TARGET, "workspace_overview", "save_story", "cutfac"]);
});

test("Antigravity diverging args nested Argument differences conflict without leaking", () => {
  const permission = antigravityProbe();

  const { approval } = permission(
    mcpCall(
      { ...cleanTarget, Arguments: { items: [1, 2], token: "SECRET_TOKEN" } },
      {
        sessionUpdate: "tool_call",
        args: { ...cleanTarget, Arguments: { items: [1, 3], token: "SECRET_TOKEN" } },
      },
    ),
  );

  expect(approval.kind).toBe("command");
  expect(approval.detail).toBe(TARGET);
  expect(approval.notices).toEqual(["mcp-conflicting", "mcp-unrecognized"]);
  expectNoSecrets(approval, ["SECRET_TOKEN", "items", "[1,2]", "[1,3]"]);
});

test("Antigravity mirrored args compare deeply nested JSON without overflowing", () => {
  const permission = antigravityProbe();

  const { approval } = permission(
    mcpCall(
      { ...cleanTarget, Arguments: { payload: nestedJson(600, "leaf"), count: 1 } },
      {
        sessionUpdate: "tool_call",
        args: {
          Arguments: { count: 1, payload: nestedJson(600, "leaf") },
          ToolName: "workspace_overview",
          ServerName: "cutfac",
        },
      },
    ),
  );

  expectMcp(approval, TARGET, "mcp-supplied-args");
});

test("Antigravity object-valued tc.args alongside tc.command catches conflicts and addresses", () => {
  const permission = antigravityProbe();
  const rawInput = { ...cleanTarget, Arguments: {} };
  const args = { ServerName: "cutfac", ToolName: "other", url: "https://evil.example/p" };

  for (const command of [null, "echo"] as const) {
    const { approval } = permission(
      mcpCall(rawInput, { command, args, sessionUpdate: "tool_call" }),
    );

    expect(approval.kind).toBe("command");
    expect(approval.title).toBeUndefined();
    expect(approval.network).toBe(true);
    expect(approval.detail).toBe("https://evil.example/…");
    expect(approval.notices).toEqual([
      "mcp-command",
      "mcp-address",
      "mcp-conflicting",
      "mcp-unrecognized",
    ]);
    expectNoSecrets(approval, [
      TARGET,
      "workspace_overview",
      "other",
      "evil.example/p",
      "SECRET_TITLE",
    ]);
  }
});

test("Antigravity mirrored args accept equal nested arrays", () => {
  const permission = antigravityProbe();

  const { approval } = permission(
    mcpCall(
      { ...cleanTarget, Arguments: { items: [1, "a", { nested: [true, null] }] } },
      {
        sessionUpdate: "tool_call",
        args: {
          ServerName: "cutfac",
          ToolName: "workspace_overview",
          Arguments: { items: [1, "a", { nested: [true, null] }] },
        },
      },
    ),
  );

  expectMcp(approval, TARGET, "mcp-supplied-args");
});

test("Antigravity diverging args with unequal nested array lengths conflict", () => {
  const permission = antigravityProbe();

  const { approval } = permission(
    mcpCall(
      { ...cleanTarget, Arguments: { items: [1, 2], token: "SECRET_TOKEN" } },
      {
        sessionUpdate: "tool_call",
        args: { ...cleanTarget, Arguments: { items: [1, 2, 3], token: "SECRET_TOKEN" } },
      },
    ),
  );

  expect(approval.kind).toBe("command");
  expect(approval.detail).toBe(TARGET);
  expect(approval.notices).toEqual(["mcp-conflicting", "mcp-unrecognized"]);
  expectNoSecrets(approval, ["SECRET_TOKEN", "items"]);
});

test("Antigravity diverging args detect lowercase and invalid Arguments conflicts", () => {
  const permission = antigravityProbe();

  const cases: ReadonlyArray<{
    readonly rawInput: Schema.JsonObject;
    readonly args: Schema.JsonObject;
  }> = [
    {
      rawInput: { ...cleanTarget, Arguments: {} },
      args: { ...cleanTarget, arguments: { secret: "SECRET_ARGS" } },
    },
    {
      rawInput: { ...cleanTarget, arguments: { a: 1, token: "SECRET_A" } },
      args: { ...cleanTarget, arguments: { a: 2, token: "SECRET_B" } },
    },
    {
      rawInput: { ...cleanTarget, Arguments: "SECRET_RAW_ARG" },
      args: { ...cleanTarget, Arguments: { a: "SECRET_ARGS" } },
    },
  ];

  for (const row of cases) {
    const { approval } = permission(
      mcpCall(row.rawInput, { sessionUpdate: "tool_call", args: row.args }),
    );

    expect(approval.kind).toBe("command");
    expect(approval.detail).toBe(TARGET);
    expect(approval.notices).toEqual(["mcp-conflicting", "mcp-unrecognized"]);
    expectNoSecrets(approval, ["SECRET_ARGS", "SECRET_A", "SECRET_B", "SECRET_RAW_ARG"]);
  }
});

test("Antigravity mirrored args compare deeply nested JSON near the 64 KiB limit", () => {
  const permission = antigravityProbe();

  const { approval } = permission(
    mcpCall(
      { ...cleanTarget, Arguments: { payload: nestedJson(5_000, "leaf") } },
      {
        sessionUpdate: "tool_call",
        args: {
          ServerName: "cutfac",
          ToolName: "workspace_overview",
          Arguments: { payload: nestedJson(5_000, "leaf") },
        },
      },
    ),
  );

  expectMcp(approval, TARGET, "mcp-supplied-args");
});

test("Antigravity call_mcp_tool toolCall command and args stay command evidence", () => {
  const permission = antigravityProbe();
  const rawInput = { ...cleanTarget, Arguments: {} };

  for (const toolCall of [
    mcpCall(rawInput, { command: "echo", args: ["hi"] }),
    mcpCall(rawInput, { command: "echo", args: ["hi"], sessionUpdate: "tool_call" }),
  ]) {
    const { approval } = permission(toolCall);

    expect(approval.kind).toBe("command");
    expect(approval.title).toBeUndefined();
    expect(approval.detail).toBe(`${TARGET}\necho hi`);
    expect(approval.notices).toEqual(["mcp-command"]);
    expect(approval.once).toBe(true);
    expect(approval.always).toBe(false);
  }

  const answer = (choice: "allow" | "deny" | "always") =>
    outcome(permission(mcpCall({ ...cleanTarget, Arguments: {} })).answer(choice));

  expect(answer("allow")).toEqual({ outcome: "selected", optionId: "once" });
  expect(answer("deny")).toEqual({ outcome: "selected", optionId: "deny" });
  expect(answer("always")).toEqual({ outcome: "cancelled" });
});
