import { expect, test } from "bun:test";

import { Effect, Exit, Layer, type Schema } from "effect";

import { agentInvocation } from "../src/core/agentCommand.ts";
import type { ParsedLine } from "../src/core/agentParse.ts";
import { runEdit } from "../src/core/agentRun.ts";
import { agentStatus } from "../src/core/agents.ts";
import { refuse } from "../src/core/approval.ts";
import { EditMaterial } from "../src/core/editMaterial.ts";
import { addFeedback, createItem, getItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(
  EditMaterial.layer.pipe(
    Layer.provideMerge(Layer.merge(tempWorkspace("OpenCode edits"), fakeAgents)),
  ),
);

it.live("OpenCode discovers provider-qualified models and notices a moved MCP workspace", () =>
  Effect.gen(function* () {
    const fake = yield* FakeAgentDir;
    const ws = yield* Workspace;

    yield* fake.bin(
      "opencode",
      `case "$1" in
--version) echo 'opencode v2.4.5' ;;
models) printf '%s\\n' 'provider/team/model:lite' 'warning' 'opencode/example-free' 'opencode/example-free' 'bad/../option' ;;
esac`,
    );

    const configured = (dir: string) =>
      ws.writeText(
        "opencode.jsonc",
        `{
      // User-installed tools can also be here.
      "mcp":{"servers":{"cutfac":{"type":"local","command":["cutfac","mcp","--workspace",${JSON.stringify(dir)}]}}}
    }`,
      );

    const status = Effect.map(agentStatus(), (rows) => rows.find((r) => r.agent === "opencode"));

    yield* configured(ws.root);
    const current = yield* status;
    expect(current?.connected).toBe(true);
    expect(current?.models.map((m) => m.id)).toEqual([
      "opencode/example-free",
      "provider/team/model:lite",
    ]);
    yield* configured("/other");
    expect((yield* status)?.connected).toBe(false);
  }),
);

const options = {
  bin: "opencode",
  newSessionId: "turn-1",
  sessionId: undefined,
  prompt: "Shorten this line.",
};

const response = (parsed: ParsedLine) => {
  if (parsed.control?.kind !== "reply") throw new Error("No reply to the agent");

  return JSON.parse(parsed.control.lines[0] ?? "");
};

function activeOpenCode(run: ReturnType<typeof agentInvocation>) {
  const parse = (message: Schema.JsonObject) => run.parse(JSON.stringify(message), "/work");
  const session = response(parse({ id: JSON.parse(run.stdin).id, result: { protocolVersion: 1 } }));
  const prompt = response(parse({ id: session.id, result: { sessionId: "ses_sample" } }));
  expect(prompt.method).toBe("session/prompt");

  return prompt.params.prompt;
}

test("OpenCode rejects explicit effort without sending an unadvertised selector", () => {
  const run = agentInvocation("opencode", { ...options, effort: "high" });
  const parse = (message: Schema.JsonObject) => run.parse(JSON.stringify(message), "/work");
  const session = response(parse({ id: JSON.parse(run.stdin).id, result: { protocolVersion: 1 } }));
  expect(session.method).toBe("session/new");
  const result = parse({ id: session.id, result: { sessionId: "ses_sample" } });
  expect(result.ended).toBe(true);
  expect(result.error?.toLowerCase()).toContain("effort");
  expect(result.control).toBeUndefined();
});

test("OpenCode cannot attach raw image paths without workspace preparation", () => {
  const run = agentInvocation("opencode", { ...options, images: ["/outside/frame.png"] });
  expect(activeOpenCode(run)).toEqual([{ type: "text", text: options.prompt }]);
});

test("ACP selects the exact model before sending a marked frame, and joins only visible answer chunks", () => {
  const model = "provider/team/model";

  const run = agentInvocation("opencode", {
    ...options,
    model,
    preparedImages: { files: ["/work/marks/#1 frame.png"], inline: new Map() },
    openCodeLaunch: { command: "cutfac", args: ["mcp", "--workspace", "/work"] },
  });

  const parse = (message: Schema.JsonObject) => run.parse(JSON.stringify(message), "/work");
  const start = response(parse({ id: JSON.parse(run.stdin).id, result: { protocolVersion: 1 } }));
  expect(start.params.mcpServers[0]).toMatchObject({
    command: "cutfac",
    args: ["mcp", "--workspace", "/work"],
  });

  const menu = (currentValue: string) => [
    {
      id: "model",
      category: "model",
      type: "select",
      currentValue,
      options: [{ value: "provider/basic" }, { value: model }],
    },
  ];

  const selected = response(
    parse({
      id: start.id,
      result: { sessionId: "ses_sample", configOptions: menu("provider/basic") },
    }),
  );

  expect(selected).toMatchObject({
    method: "session/set_config_option",
    params: { configId: "model", value: model },
  });

  const commands = parse({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "ses_sample",
      update: {
        sessionUpdate: "available_commands_update",
        availableCommands: [
          { name: "compact", description: "Summarize the session" },
          { name: "review", description: "Private workspace instructions" },
        ],
      },
    },
  });

  expect(commands.events).toEqual([{ type: "session", commands: ["compact", "review"] }]);
  const prompt = response(parse({ id: selected.id, result: { configOptions: menu(model) } }));
  expect(prompt.params.prompt).toContainEqual(
    expect.objectContaining({ uri: "file:///work/marks/%231%20frame.png" }),
  );

  const chunk = (sessionUpdate: string, text: string) =>
    parse({
      method: "session/update",
      params: {
        sessionId: "ses_sample",
        update: { sessionUpdate, content: { type: "text", text } },
      },
    });

  chunk("agent_thought_chunk", "private");
  chunk("agent_message_chunk", "Short");
  chunk("agent_message_chunk", "ened.");
  const done = parse({ id: prompt.id, result: { stopReason: "end_turn" } });
  expect(done.reply).toBe("Shortened.");
  expect(done.events).toEqual([{ type: "text", text: "Shortened." }]);
});

test("a failed OpenCode compaction is not recorded as completed", () => {
  const run = agentInvocation("opencode", options);
  activeOpenCode(run);
  const parse = (message: Schema.JsonObject) => run.parse(JSON.stringify(message), "/work");

  const compact = (status: string) =>
    parse({
      method: "session/update",
      params: {
        sessionId: "ses_sample",
        update: {
          sessionUpdate: "session_info_update",
          _meta: { "opencode/compaction": { status } },
        },
      },
    }).events;

  expect(compact("failed")).toEqual([{ type: "compaction", state: "failed" }]);
});

test("ACP never offers to save consent for sending feedback, even when OpenCode offers it", () => {
  const run = agentInvocation("opencode", { ...options, openCodeMode: "full" });
  activeOpenCode(run);

  const request = (id: string) =>
    run.parse(
      JSON.stringify({
        id,
        method: "session/request_permission",
        params: {
          sessionId: "ses_sample",
          toolCall: { name: "cutfac_send_feedback_to_cutfac", title: "Send a report" },
          options: [
            { optionId: "once", kind: "allow_once" },
            { optionId: "save", kind: "allow_always" },
          ],
        },
      }),
      "/work",
    );

  const { control } = request("send");

  if (control?.kind !== "ask") throw new Error("Expected approval");
  expect(control.request.approval.always).toBe(false);
  expect(JSON.parse(control.request.answer("always")).result.outcome).toEqual({
    outcome: "cancelled",
  });
  const retry = request("retry").control;

  if (retry?.kind !== "ask") throw new Error("Expected fresh approval");
  expect(JSON.parse(retry.request.answer("allow")).result.outcome.optionId).toBe("once");
});

test("ACP sends the option value behind a displayed answer, including custom answers", () => {
  const run = agentInvocation("opencode", options);
  activeOpenCode(run);

  const { control } = run.parse(
    JSON.stringify({
      id: 0,
      method: "elicitation/create",
      params: {
        sessionId: "ses_sample",
        mode: "form",
        message: "Pick",
        requestedSchema: {
          properties: {
            q0: { type: "string", title: "Size", oneOf: [{ const: "s", title: "Small" }] },
            q1: { type: "string", title: "Color", oneOf: [{ const: "b", title: "Blue" }] },
            q1_custom: { type: "string" },
          },
        },
      },
    }),
    "/work",
  );

  if (control?.kind !== "ask") throw new Error("Expected a question");
  expect(control.request.approval.questions?.map((q) => q.question)).toEqual(["Size", "Color"]);
  const sent = control.request.answer({ answers: { q0: ["Small"], q1: ["Gold"] } });
  expect(JSON.parse(sent)).toMatchObject({
    id: 0,
    result: { action: "accept", content: { q0: "s", q1_custom: "Gold" } },
  });
});

it.live("declining an OpenCode command records cancellation without a failed run or a retry", () =>
  Effect.gen(function* () {
    const fakes = yield* FakeAgentDir;
    yield* fakes.bin(
      "opencode",
      `while IFS= read -r line; do
  case "$line" in
    *initialize*) echo '{"id":1,"result":{"protocolVersion":1}}' ;;
    *session/new*) echo '{"id":2,"result":{"sessionId":"ses_cancel"}}' ;;
    *session/prompt*) echo '{"id":0,"method":"session/request_permission","params":{"sessionId":"ses_cancel","toolCall":{"title":"pwd","kind":"execute"},"options":[{"kind":"allow_once","optionId":"yes"},{"kind":"reject_once","optionId":"no"}]}}' ;;
    *'"optionId":"no"'*) echo '{"id":5,"result":{"stopReason":"cancelled"}}'; exit ;;
    *) exit 3 ;;
  esac
done`,
    );
    const { id } = yield* createItem({ title: "Draft" });
    const { feedback } = yield* addFeedback(id, { body: "Check the folder." });

    const result = yield* Effect.exit(
      runEdit(undefined)(
        { itemId: id, feedbackId: feedback.id, agent: "opencode" },
        () => Effect.void,
        refuse,
      ),
    );

    const { doc } = yield* getItem(id);
    expect(doc.feedback[0]?.run?.status).toBe("stopped");
    expect(Exit.isFailure(result)).toBe(true);
    expect(doc.sessions.opencode).toBe("ses_cancel");
  }),
);
