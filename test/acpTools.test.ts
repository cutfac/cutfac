import { expect, test } from "bun:test";

import type { Schema } from "effect";

import { acpReader } from "../src/core/acp.ts";
import { acpInitializeLine } from "../src/core/acpSchema.ts";
import { NOTHING, type RunEvent } from "../src/core/agentParse.ts";
import { antigravityInvocation } from "../src/core/antigravity.ts";

function client(
  parse: ReturnType<typeof antigravityInvocation>["parse"] = acpReader({
    agentTitle: "Studio",
    newSessionId: "turn",
    sessionId: undefined,
    prompt: "Cut",
  }),
) {
  const receive = (message: Schema.JsonObject) =>
    parse(JSON.stringify({ jsonrpc: "2.0", ...message }), "/work");

  function respond(request: string, result: Schema.JsonObject) {
    const { id }: { id: number } = JSON.parse(request);
    const { control } = receive({ id, result });

    if (control?.kind !== "reply" || !control.lines[0]) throw new Error("Expected RPC");

    return control.lines[0];
  }

  const session = respond(acpInitializeLine(), { protocolVersion: 1 });
  const prompt: { id: number } = JSON.parse(respond(session, { sessionId: "s" }));

  return {
    update: (update: Schema.JsonObject) =>
      receive({ method: "session/update", params: { sessionId: "s", update } }),
    end: () => receive({ id: prompt.id, result: { stopReason: "end_turn" } }),
  };
}

test("tool details appear exactly once even when delayed or the opening call was missed", () => {
  const c = client();
  const call = { sessionUpdate: "tool_call", toolCallId: "a" };

  const update = {
    sessionUpdate: "tool_call_update",
    kind: "edit",
    locations: [{ path: "/work/a.ts" }, { path: "/work/b.ts" }],
  };

  const events = [
    call,
    { ...update, toolCallId: "a" },
    { ...update, toolCallId: "a", title: "Complete" },
    { ...update, toolCallId: "b", title: "Rename" },
    { ...call, toolCallId: "c", title: "Run", rawInput: { command: "pwd" } },
    { ...update, toolCallId: "c" },
  ].flatMap((u) => c.update(u).events);

  expect(events).toEqual([
    { type: "tool", name: "edit", detail: "a.ts" },
    { type: "tool", name: "Rename", detail: "a.ts" },
    { type: "tool", name: "Run", detail: "pwd" },
  ]);
});

const read = { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read" };

const search = { sessionUpdate: "tool_call", toolCallId: "t2", title: "Search" };

const pathUpdate = {
  sessionUpdate: "tool_call_update",
  toolCallId: "t1",
  rawInput: { path: "/work/a.ts" },
};

const chunk = (text: string) => ({
  sessionUpdate: "agent_message_chunk",
  content: { type: "text", text },
});

test("a late tool update with no opening call cannot split the answer", () => {
  const c = client();
  c.update(chunk("One "));
  const late = c.update({ ...pathUpdate, title: "Read", status: "completed" });
  c.update(chunk("answer."));
  const done = c.end();
  expect(done.reply).toBe("One answer.");
  expect([...late.events, ...done.events].filter((e) => e.type === "text")).toEqual([
    { type: "text", text: "One answer." },
  ]);
});

test("turn end seals the reader against late tools and duplicate completion", () => {
  const c = client();
  expect(c.end().ended).toBe(true);
  expect(c.update({ ...read, rawInput: { path: "/work/a.ts" } })).toEqual(NOTHING);
  expect(c.end()).toEqual(NOTHING);
});

test("session deltas expose only progress, context counts, safe mode and command names", () => {
  const c = client();
  c.update(chunk("All "));

  const usage = {
    sessionUpdate: "usage_update",
    used: 123,
    size: 4096,
    cost: { amount: 1, currency: "USD" },
  };

  const events = [
    {
      sessionUpdate: "plan",
      entries: ["completed", "in_progress", "pending"].map((status) => ({
        status,
        priority: "medium",
        content: "Private task",
      })),
    },
    usage,
    { sessionUpdate: "current_mode_update", currentModeId: "accept-edits" },
    { sessionUpdate: "current_mode_update", currentModeId: "unsafe\ntext" },
    {
      sessionUpdate: "available_commands_update",
      availableCommands: [{ name: "compact", description: "Private description" }],
    },
    { ...usage, used: 234 },
  ].flatMap((update) => c.update(update).events);

  expect(events).toEqual([
    { type: "session", plan: { completed: 1, total: 3 } },
    { type: "session", usage: { used: 123, size: 4096 } },
    { type: "session", mode: "accept-edits" },
    { type: "session", commands: ["compact"] },
    { type: "session", usage: { used: 234, size: 4096 } },
  ]);
  c.update(chunk("done."));
  expect(c.end().reply).toBe("All done.");
});

for (const delayed of [true, false]) {
  test(`a concurrent search leaves Read pending until ${delayed ? "its path arrives" : "turn end"}`, () => {
    const c = client();
    expect(c.update(read)).toEqual(NOTHING);
    expect(c.update(search)).toEqual(NOTHING);
    expect(
      c.update({ ...pathUpdate, toolCallId: "t2", rawInput: { path: "/work/b.ts" } }).events,
    ).toEqual([{ type: "tool", name: "Search", detail: "b.ts" }]);

    if (delayed) {
      expect(c.update(pathUpdate).events).toEqual([{ type: "tool", name: "Read", detail: "a.ts" }]);
      expect(c.end().events).toEqual([]);
    } else {
      expect(c.end().events).toEqual([{ type: "tool", name: "Read" }]);
    }
  });
}

test("waiting for a tool path neither splits the reply nor duplicates the step", () => {
  const c = client();
  expect(c.update(read)).toEqual(NOTHING);
  expect(c.update(chunk("First part, "))).toEqual(NOTHING);
  expect(c.update(pathUpdate).events).toEqual([{ type: "tool", name: "Read", detail: "a.ts" }]);
  expect(c.update(chunk("second part."))).toEqual(NOTHING);
  expect(c.end()).toMatchObject({
    reply: "First part, second part.",
    events: [{ type: "text", text: "First part, second part." }],
  });
});

test("a tool without details emits once at completion", () => {
  const c = client();
  expect(c.update(read)).toEqual(NOTHING);
  const completed = { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" };
  expect(c.update(completed).events).toEqual([{ type: "tool", name: "Read" }]);
  expect(c.update(completed)).toEqual(NOTHING);
  expect(c.end().events).toEqual([]);
});

function antigravityClient() {
  return client(
    antigravityInvocation({
      bin: "agy",
      newSessionId: "t",
      sessionId: undefined,
      prompt: "Cut",
    }).parse,
  );
}

const mcpTarget = { ServerName: "cutfac", ToolName: "workspace_overview" } as const;

const TARGET = "cutfac / workspace_overview";

function expectNoSecrets(events: readonly RunEvent[], secrets: readonly string[]) {
  const serialized = JSON.stringify(events);

  for (const secret of secrets) expect(serialized).not.toContain(secret);
}

test("Antigravity progress names call_mcp_tool while a generic agent stays opaque", () => {
  const rawInput = {
    ...mcpTarget,
    Arguments: { marker: "INERT_PRIVATE_MARKER" },
    arguments: { marker: "INERT_PRIVATE_MARKER", path: "/private/INERT_PRIVATE_MARKER" },
  };

  const call = { sessionUpdate: "tool_call", toolCallId: "mcp", name: "call_mcp_tool" };
  const done = { sessionUpdate: "tool_call_update", toolCallId: "mcp", status: "completed" };

  for (const [c, updated, completed] of [
    [
      antigravityClient(),
      [{ type: "tool", name: "call_mcp_tool", detail: "cutfac / workspace_overview" }],
      [],
    ],
    [client(), [], [{ type: "tool", name: "call_mcp_tool" }]],
  ] as const) {
    expect(c.update(call).events).toEqual([]);
    expect(c.update({ ...done, status: "in_progress", rawInput }).events).toEqual(updated);
    expect(c.update(done).events).toEqual(completed);
    expect(c.end().events).toEqual([]);
  }
});

for (const [scenario, opening, update, expected] of [
  [
    "a blank update retains the trimmed dispatcher name",
    { name: "  call_mcp_tool  " },
    {
      name: " ",
      rawInput: {
        ServerName: "cutfac",
        ToolName: "workspace_overview",
        description: "INERT_PRIVATE_MARKER",
      },
    },
    { name: "call_mcp_tool", detail: "cutfac / workspace_overview" },
  ],
  [
    "a late dispatcher name identifies an earlier target independently of title",
    { title: "other / tool", rawInput: { ServerName: "cutfac", ToolName: "workspace_overview" } },
    { name: "call_mcp_tool" },
    { name: "call_mcp_tool", detail: "cutfac / workspace_overview" },
  ],
  [
    "a later location does not displace the buffered command",
    { name: "call_mcp_tool", rawInput: { command: "pwd" } },
    {
      locations: [{ path: "/work/cut.md" }],
      rawInput: { ServerName: "cutfac", ToolName: "workspace_overview" },
    },
    { name: "call_mcp_tool", detail: "cutfac / workspace_overview\npwd" },
  ],
  [
    "conflicting replacement targets invalidate the earlier pair",
    { rawInput: { server: "a", tool: "b" } },
    {
      name: "call_mcp_tool",
      status: "completed",
      rawInput: { server: "x", tool: "y", ServerName: "other", ToolName: "wrong" },
    },
    { name: "call_mcp_tool" },
  ],
  [
    "a title-only update does not displace an established call_mcp_tool name",
    { name: "call_mcp_tool" },
    {
      title: "Call MCP Tool: SECRET_TITLE",
      rawInput: { ServerName: "cutfac", ToolName: "workspace_overview" },
    },
    { name: "call_mcp_tool", detail: "cutfac / workspace_overview" },
  ],
  [
    "a late ordinary tool name keeps the original path",
    { rawInput: { server: "a", tool: "b", path: "/work/a.ts" } },
    { name: "read" },
    { name: "read", detail: "a.ts" },
  ],
] as const) {
  test(`Antigravity progress: ${scenario}`, () => {
    const c = antigravityClient();
    expect(c.update({ sessionUpdate: "tool_call", toolCallId: "mcp", ...opening }).events).toEqual(
      [],
    );
    expect(
      c.update({ sessionUpdate: "tool_call_update", toolCallId: "mcp", ...update }).events,
    ).toEqual([{ type: "tool", ...expected }]);
  });
}

test("Antigravity progress holds unnamed suspected dispatcher calls and sanitizes buffered URLs", () => {
  const resolved = {
    type: "tool",
    name: "call_mcp_tool",
    detail: `${TARGET}\nhttps://example.test/…`,
  } as const;

  const partialOpening = {
    sessionUpdate: "tool_call",
    toolCallId: "mcp",
    rawInput: { ServerName: "cutfac", url: "https://example.test/secret?q=INERT_MARKER" },
  };

  for (const [opening, update, expected] of [
    [
      partialOpening,
      { sessionUpdate: "tool_call_update", toolCallId: "mcp", status: "completed" },
      { type: "tool", name: "Antigravity", detail: "https://example.test/…" },
    ],
    [
      partialOpening,
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "mcp",
        name: "call_mcp_tool",
        rawInput: mcpTarget,
      },
      resolved,
    ],
    ...(
      [
        ["t", { url: "https://example.test/?q=INERT_MARKER" }],
        ["t2", { arguments: {}, url: "https://example.test/?q=INERT_MARKER" }],
      ] as const
    ).map(
      ([toolCallId, rawInput]) =>
        [
          { sessionUpdate: "tool_call", toolCallId, rawInput },
          {
            sessionUpdate: "tool_call_update",
            toolCallId,
            name: "call_mcp_tool",
            rawInput: mcpTarget,
            status: "completed",
          },
          resolved,
        ] as const,
    ),
  ] as const) {
    const c = antigravityClient();
    expect(c.update(opening).events).toEqual([]);
    const { events } = c.update(update);
    expect(events).toEqual([expected]);
    expectNoSecrets(events, ["INERT_MARKER", "secret"]);
    expect(c.end().events).toEqual([]);
  }
});

test("Antigravity progress hides credential-bearing and shell command payloads on call_mcp_tool", () => {
  for (const extra of [
    { command: "client", args: ["--token", "two INERT_MARKER"] },
    { command: "sh", args: ["-c", "client --token INERT_MARKER"] },
    { url: "https://example.test\nINERT_MARKER" },
    { command: "curl", args: ["https://example.test\n/hidden?q=INERT_MARKER"] },
    { command: "env", args: ["-S", 'sh -c "client --token INERT_MARKER"'] },
  ] as const) {
    const c = antigravityClient();

    const { events } = c.update({
      sessionUpdate: "tool_call",
      toolCallId: "mcp",
      name: "call_mcp_tool",
      rawInput: { ...mcpTarget, ...extra },
    });

    expect(events).toEqual([{ type: "tool", name: "call_mcp_tool", detail: TARGET }]);
    expectNoSecrets(events, ["INERT_MARKER", "hidden", "token", "two"]);
    expect(c.end().events).toEqual([]);
  }
});

test("Antigravity progress emits one generic sanitized step when identity stays unresolved", () => {
  const opening = {
    sessionUpdate: "tool_call",
    toolCallId: "t",
    title: "Read",
    rawInput: { path: "/work/cut.mp4" },
    locations: [{ path: "/work/secret.mp4" }],
  };

  for (const complete of [true, false]) {
    const c = antigravityClient();
    expect(c.update(opening).events).toEqual([]);

    const events = complete
      ? c.update({ sessionUpdate: "tool_call_update", toolCallId: "t", status: "completed" }).events
      : c.end().events;

    expect(events).toEqual([{ type: "tool", name: "Antigravity" }]);
    expectNoSecrets(events, ["Read", "cut.mp4", "secret.mp4"]);

    if (complete) expect(c.end().events).toEqual([]);
  }
});

test("Antigravity progress sanitizes buffered address metadata on delayed target", () => {
  const c = antigravityClient();

  expect(
    c.update({
      sessionUpdate: "tool_call",
      toolCallId: "mcp",
      name: "call_mcp_tool",
      rawInput: { url: "https://user:pass@evil.example/hook?token=SECRET_Q" },
    }).events,
  ).toEqual([]);

  const { events } = c.update({
    sessionUpdate: "tool_call_update",
    toolCallId: "mcp",
    rawInput: mcpTarget,
  });

  expect(events).toEqual([
    { type: "tool", name: "call_mcp_tool", detail: `${TARGET}\nhttps://evil.example/…` },
  ]);
  expectNoSecrets(events, ["user", "pass", "hook", "SECRET_Q"]);
  expect(c.end().events).toEqual([]);
});

test("Antigravity progress merges buffered command and delayed address, clamping without target", () => {
  const mixed = antigravityClient();

  expect(
    mixed.update({
      sessionUpdate: "tool_call",
      toolCallId: "mcp",
      name: "call_mcp_tool",
      rawInput: { command: "pwd" },
    }).events,
  ).toEqual([]);

  const merged = mixed.update({
    sessionUpdate: "tool_call_update",
    toolCallId: "mcp",
    rawInput: {
      ...mcpTarget,
      url: "https://user:pass@evil.example/secret?token=SECRET_Q",
      extra: "SECRET_EXTRA",
    },
  }).events;

  expect(merged).toEqual([
    { type: "tool", name: "call_mcp_tool", detail: `${TARGET}\npwd\nhttps://evil.example/…` },
  ]);
  expectNoSecrets(merged, ["user", "pass", "secret", "SECRET_Q", "SECRET_EXTRA"]);
  expect(mixed.end().events).toEqual([]);

  const clamped = antigravityClient();

  expect(
    clamped.update({
      sessionUpdate: "tool_call",
      toolCallId: "mcp",
      name: "call_mcp_tool",
      rawInput: { command: `pwd ${"a".repeat(140)}` },
    }).events,
  ).toEqual([]);

  const finished = clamped.update({
    sessionUpdate: "tool_call_update",
    toolCallId: "mcp",
    status: "completed",
    rawInput: {
      url: "https://user:pass@evil.example/secret?token=SECRET_Q",
      extra: "SECRET_EXTRA",
    },
  }).events;

  expect(finished).toHaveLength(1);
  const event = finished[0];
  expect(event?.type).toBe("tool");

  if (event?.type !== "tool") throw new Error("Expected a tool event");
  expect(event.name).toBe("call_mcp_tool");
  expect(event.detail).toBeDefined();
  expect(event.detail?.startsWith("pwd ")).toBe(true);
  expect(event.detail).toContain("\nhttps://evil");
  expect((event.detail ?? "").length).toBeLessThanOrEqual(160);
  expectNoSecrets(finished, ["user", "pass", "secret", "SECRET_Q", "SECRET_EXTRA"]);
  expect(clamped.end().events).toEqual([]);
});
