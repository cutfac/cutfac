import { expect, test } from "bun:test";

import type { Schema } from "effect";

import { acpReader } from "../src/core/acp.ts";
import { acpInitializeLine } from "../src/core/acpSchema.ts";
import { NOTHING } from "../src/core/agentParse.ts";

function client() {
  const parse = acpReader({
    agentTitle: "Studio",
    newSessionId: "turn",
    sessionId: undefined,
    prompt: "Cut",
  });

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
