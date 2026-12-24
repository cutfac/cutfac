import { expect, test } from "bun:test";

import type { Schema } from "effect";

import { acpReader } from "../src/core/acp.ts";
import { type AcpId, acpInitializeLine } from "../src/core/acpSchema.ts";
import type { ParsedLine } from "../src/core/agentParse.ts";
import { answers } from "../src/core/approval.ts";

const choices = [
  { kind: "reject_always", optionId: "never" },
  { kind: "allow_always", optionId: "save" },
  { kind: "allow_once", optionId: "yes" },
  { kind: "reject_once", optionId: "no" },
];

function ask({ control }: ParsedLine) {
  if (control?.kind !== "ask") throw new Error("Expected board approval");

  return control.request;
}

function client(active = true) {
  const parse = acpReader({
    agentTitle: "Studio",
    newSessionId: "turn",
    sessionId: "s",
    prompt: "Cut",
    disallowAlways: (call) => call.name === "publish",
  });

  const receive = (message: Schema.JsonObject) =>
    parse(JSON.stringify({ jsonrpc: "2.0", ...message }), "/work");

  function respond(request: string, result: Schema.JsonObject) {
    const { id }: { id: AcpId } = JSON.parse(request);
    const { control } = receive({ id, result });

    if (control?.kind !== "reply" || !control.lines[0]) throw new Error("Expected RPC");

    return control.lines[0];
  }

  const session = respond(acpInitializeLine(), {
    protocolVersion: 1,
    agentCapabilities: { loadSession: true },
  });

  const prompt = active ? respond(session, { sessionId: "s" }) : undefined;

  const end = () => {
    if (!prompt) throw new Error("No active prompt");

    return receive({ id: JSON.parse(prompt).id, result: { stopReason: "end_turn" } });
  };

  const permission = (id: AcpId, toolCall: Schema.JsonObject, options = choices) =>
    ask(
      receive({
        id,
        method: "session/request_permission",
        params: { sessionId: "s", toolCall, options },
      }),
    );

  const form = (id: AcpId, properties: Schema.JsonObject, required?: string[]) =>
    ask(
      receive({
        id,
        method: "elicitation/create",
        params: {
          sessionId: "s",
          mode: "form",
          message: "Choose",
          requestedSchema: { type: "object", properties, ...(required && { required }) },
        },
      }),
    );

  const cancel = (requestId: AcpId) =>
    receive({ method: "$/cancel_request", params: { requestId } });

  return { receive, permission, form, cancel, end };
}

const permissionRequest = (sessionId: string) => ({
  id: "check",
  method: "session/request_permission",
  params: { sessionId, toolCall: { name: "run" }, options: choices },
});

test("out-of-turn or foreign requests are cancelled without asking the board", () => {
  const c = client();

  const foreignForm = c.receive({
    id: 0,
    method: "elicitation/create",
    params: {
      sessionId: "other",
      mode: "form",
      message: "Pick",
      requestedSchema: { properties: { size: { type: "string" } } },
    },
  });

  const foreignPermission = c.receive(permissionRequest("other"));
  const earlyPermission = client(false).receive(permissionRequest("s"));

  for (const [parsed, id, result] of [
    [foreignForm, 0, { action: "cancel" }],
    [foreignPermission, "check", { outcome: { outcome: "cancelled" } }],
    [earlyPermission, "check", { outcome: { outcome: "cancelled" } }],
  ] as const) {
    if (parsed.control?.kind !== "reply") throw new Error("Expected automatic cancellation");
    expect(parsed.control.lines.map((line) => JSON.parse(line))).toEqual([
      { jsonrpc: "2.0", id, result },
    ]);
  }
});

test("a prompt ending invalidates unanswered board approvals", () => {
  const c = client();
  const pending = c.permission(0, { name: "run" });
  expect(c.end().ended).toBe(true);
  expect(pending.answer("allow")).toBe("");
  expect(c.cancel(0)).toEqual({ events: [] });
});

test("permission answers use offered IDs, prefer one-time denial and honor the save veto", () => {
  const c = client();

  for (const [answer, optionId] of [
    ["allow", "yes"],
    ["always", "save"],
    ["deny", "no"],
  ] as const) {
    const edit = c.permission(answer, { kind: "edit", locations: [{ path: "/work/cut.md" }] });
    expect(edit.approval).toMatchObject({ always: true, detail: "cut.md" });
    expect(JSON.parse(edit.answer(answer))).toMatchObject({
      id: answer,
      result: { outcome: { outcome: "selected", optionId } },
    });
  }

  const publish = c.permission("publish", { name: "publish" });
  expect(publish.approval.always).toBe(false);
  expect(JSON.parse(publish.answer("always")).result.outcome).toEqual({ outcome: "cancelled" });
});

test("plain denial never commits to a permanent rejection", () => {
  const request = client().permission(2, { name: "edit" }, [
    { kind: "allow_once", optionId: "yes" },
    { kind: "reject_always", optionId: "never" },
  ]);

  expect(JSON.parse(request.answer("deny")).result).toEqual({ outcome: { outcome: "cancelled" } });
});

test("command review preserves string, list, nested and title-only inputs", () => {
  const nested = { arguments: { command: "ls -la" } };

  for (const rawInput of ["ls -la", ["ls", "-la"], nested, null]) {
    const request = client().permission(0, {
      name: null,
      kind: rawInput === nested ? "execute" : null,
      locations: null,
      title: rawInput === null ? "ls -la" : "Inspect",
      rawInput,
    });

    if (rawInput === null) expect(request.approval.title).toBe("ls -la");
    else expect(request.approval).toMatchObject({ title: "Inspect", detail: "ls -la" });

    if (rawInput === nested) expect(request.approval.kind).toBe("command");
    expect(JSON.parse(request.answer("allow")).result.outcome).toEqual({
      outcome: "selected",
      optionId: "yes",
    });
  }
});

test("reviewable forms preserve custom selections and distinguish decline from cancellation", () => {
  const properties = {
    size: { type: "string", oneOf: [{ title: "Small", const: "s" }] },
    tags: {
      type: "array",
      items: {
        anyOf: [
          { title: "News", const: "n" },
          { title: "Sport", const: "sp" },
        ],
      },
    },
    tags_custom: { type: "string" },
  };

  const c = client();
  const form = c.form(0, properties);
  expect(form.approval.review).toBe(true);
  expect(form.approval.questions).toMatchObject([
    { id: "size", multiple: false, other: false },
    { id: "tags", multiple: true, other: true },
  ]);
  const accepted = form.answer({ answers: { size: ["Small"], tags: ["News", "Sport", "Art"] } });
  expect(JSON.parse(accepted)).toMatchObject({
    id: 0,
    result: { action: "accept", content: { size: "s", tags: ["n", "sp"], tags_custom: "Art" } },
  });
  expect(JSON.parse(c.form(1, properties).answer("deny")).result).toEqual({ action: "decline" });
  expect(JSON.parse(c.form(2, properties).answer("cancel")).result).toEqual({ action: "cancel" });
});

test("form enums constrain choices and primitive answers keep their JSON types", () => {
  const request = client().form(43, {
    strategy: { type: "string", enum: ["conservative", "balanced", "aggressive"] },
    duration: { type: "number" },
    captions: { type: "boolean" },
  });

  const questions = request.approval.questions;
  const strategy = questions?.find((q) => q.id === "strategy");
  expect(strategy?.other).toBe(false);
  expect(strategy?.options.map((o) => o.label)).toEqual(["conservative", "balanced", "aggressive"]);
  const captions = questions?.find((q) => q.id === "captions");
  const off = captions?.options.find((o) => /^(no|false)$/i.test(o.label))?.label ?? "false";

  const answer = request.answer({
    answers: { strategy: ["balanced"], duration: ["2.5"], captions: [off] },
  });

  expect(JSON.parse(answer).result).toEqual({
    action: "accept",
    content: { strategy: "balanced", duration: 2.5, captions: false },
  });
});

test("an ACP form rejects invalid counts before settlement and accepts a corrected count alone", () => {
  const request = client().form(
    44,
    { count: { type: "integer", minimum: 1 }, note: { type: "string" } },
    ["count"],
  );

  expect(answers(request.approval, { answers: { note: ["Preview"] } })).toBe(false);

  for (const count of ["0", "1.5"]) {
    expect(answers(request.approval, { answers: { count: [count] } })).toBe(false);
  }

  const valid = { answers: { count: ["1"] } };
  expect(answers(request.approval, valid)).toBe(true);
  expect(JSON.parse(request.answer(valid)).result).toEqual({
    action: "accept",
    content: { count: 1 },
  });
});

for (const [key, title] of [
  ["password", "Password"],
  ["extra", "Recovery code"],
  ["q0", "API 키를 입력하세요"],
  ["q0", "인증 코드"],
  ["q0", "Enter your sign-in code"],
  ["q0", "로그인 코드"],
  ["q0", "패스워드"],
] as const) {
  test(`a ${title} field cancels the entire form before it can reach the board`, () => {
    const { events, control } = client().receive({
      id: "profile",
      method: "elicitation/create",
      params: {
        sessionId: "s",
        mode: "form",
        message: "Complete your profile",
        requestedSchema: {
          type: "object",
          properties: {
            name: { type: "string" },
            [key]: { type: "string", title },
          },
        },
      },
    });

    expect(events).toEqual([]);

    if (control?.kind !== "reply") throw new Error("Expected automatic cancellation");
    expect(JSON.parse(control.lines[0] ?? "")).toMatchObject({
      id: "profile",
      result: { action: "cancel" },
    });
  });
}

test("withdrawal settles numeric and string IDs independently with exactly one typed response", () => {
  const c = client();
  const permission = c.permission(1, { name: "run" });
  const form = c.form("1", { title: { type: "string" } });
  expect(permission.approval.id).not.toBe(form.approval.id);

  for (const [id, request, result] of [
    [1, permission, { outcome: { outcome: "cancelled" } }],
    ["1", form, { action: "cancel" }],
  ] as const) {
    const { control } = c.cancel(id);

    if (control?.kind !== "cancel") throw new Error("Expected withdrawal");

    expect(control.id).toBe(request.approval.id);
    expect(control.lines?.map((line) => JSON.parse(line))).toEqual([
      { jsonrpc: "2.0", id, result },
    ]);
    expect(request.answer("allow")).toBe("");
    expect(c.cancel(id)).toEqual({ events: [] });
  }
});

test("a request can be shown and answered only once, even across resends and cancellation", () => {
  const c = client();
  const rpc = permissionRequest("s");
  const request = ask(c.receive(rpc));
  expect(c.receive(rpc)).toEqual({ events: [] });
  expect(JSON.parse(request.answer("allow"))).toMatchObject({
    id: rpc.id,
    result: { outcome: { optionId: "yes" } },
  });
  expect(request.answer("deny")).toBe("");
  expect(c.cancel(rpc.id)).toEqual({ events: [] });
  expect(c.receive(rpc)).toEqual({ events: [] });
});

test("unimplemented client methods get a correlated JSON-RPC method-not-found error", () => {
  const { control } = client().receive({
    id: 12,
    method: "terminal/create",
    params: { sessionId: "s" },
  });

  if (control?.kind !== "reply") throw new Error("Expected method-not-found response");

  expect(JSON.parse(control.lines[0] ?? "")).toMatchObject({
    jsonrpc: "2.0",
    id: 12,
    error: { code: -32601 },
  });
});
