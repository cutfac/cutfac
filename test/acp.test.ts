import { expect, test } from "bun:test";

import { Context, Effect, Layer, type Schema } from "effect";

import { type AcpClientOptions, acpReader, loadAcpImages } from "../src/core/acp.ts";
import { acpInitializeLine } from "../src/core/acpSchema.ts";
import type { ParsedLine } from "../src/core/agentParse.ts";
import { APP_VERSION } from "../src/core/build.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const init: { id: number } = JSON.parse(acpInitializeLine());

function outbound({ control }: ParsedLine): {
  id: number;
  method: string;
  params: Schema.JsonObject;
} {
  if (control?.kind !== "reply" || control.lines.length !== 1) throw new Error("Expected one RPC");

  return JSON.parse(control.lines[0] ?? "");
}

function client(options: Partial<AcpClientOptions> = {}) {
  const parse = acpReader({
    agentTitle: "Studio",
    newSessionId: "turn",
    sessionId: undefined,
    prompt: "Cut",
    ...options,
  });

  const receive = (message: Schema.JsonObject) =>
    parse(JSON.stringify({ jsonrpc: "2.0", ...message }), "/work");

  const ok = ({ id }: { id: number }, result: Schema.JsonObject = {}) => receive({ id, result });

  const start = (agentCapabilities: Schema.JsonObject = {}) =>
    outbound(ok(init, { protocolVersion: 1, agentCapabilities }));

  const prompt = (caps?: Schema.JsonObject) => outbound(ok(start(caps), { sessionId: "s" }));

  const update = (body: Schema.JsonObject, sessionId = "s") =>
    receive({ method: "session/update", params: { sessionId, update: body } });

  return { receive, ok, start, prompt, update, parse };
}

test("ACP advertises form elicitation and refuses to launch without v1 and a working directory", () => {
  expect(JSON.parse(acpInitializeLine())).toMatchObject({
    jsonrpc: "2.0",
    method: "initialize",
    params: {
      protocolVersion: 1,
      clientInfo: { name: "cutfac", version: APP_VERSION },
      clientCapabilities: { elicitation: { form: {} } },
    },
  });

  for (const [protocolVersion, root] of [
    [2, "/work"],
    [1, undefined],
  ] as const) {
    const result = client().parse(
      JSON.stringify({ id: init.id, result: { protocolVersion } }),
      root,
    );

    expect(result).toMatchObject({ ended: true, error: expect.stringContaining("Studio") });
    expect(result.control).toBeUndefined();
  }
});

const auth = { protocolVersion: 1, authMethods: [{ id: "first" }, { id: "personal" }] };

const authMethod: AcpClientOptions["authMethod"] = (methods) => methods.at(-1)?.id;

test("an empty authentication menu goes directly to session creation", () => {
  const c = client({ authMethod });
  expect(outbound(c.ok(init, { protocolVersion: 1, authMethods: [] })).method).toBe("session/new");
});

test("the workspace and MCP servers are sent only after the selected login succeeds", () => {
  const server = { name: "tools", command: "studio", args: ["serve"], env: [] };
  const c = client({ authMethod, mcpServers: [server] });
  const login = outbound(c.ok(init, auth));
  expect(login).toMatchObject({ method: "authenticate", params: { methodId: "personal" } });
  expect(c.ok(init, auth).control).toBeUndefined();
  const session = outbound(c.ok(login));
  expect(session.method).toBe("session/new");
  expect(session.params).toEqual({ cwd: "/work", mcpServers: [server] });
});

test("authentication failures are actionable even outside authenticate", () => {
  for (const [phase, code, message] of [
    ["login", -32603, "Expired"],
    ["session", -32000, "Credentials missing"],
    ["prompt", -32603, "Authentication required"],
  ] as const) {
    const c = client({ authMethod });

    const request = { login: () => outbound(c.ok(init, auth)), session: c.start, prompt: c.prompt }[
      phase
    ]();

    const failure = c.receive({ id: request.id, error: { code, message } });
    expect(failure).toMatchObject({ ended: true, signedOut: true, error: message });
    expect(failure.control).toBeUndefined();
  }
});

test("a stale authentication error cannot interrupt an active prompt", () => {
  const c = client();
  const prompt = c.prompt();
  const stale = c.receive({ id: 999, error: { code: -32000, message: "Sign in" } });
  expect(stale).toEqual({ events: [] });
  c.update(chunk("Finished"));
  expect(c.ok(prompt, { stopReason: "end_turn" })).toMatchObject({
    ended: true,
    reply: "Finished",
  });
});

test("resume wins over load; otherwise load requires the top-level capability", () => {
  for (const [caps, method] of [
    [{ sessionCapabilities: { resume: {}, load: {} }, loadSession: true }, "session/resume"],
    [{ loadSession: true }, "session/load"],
  ] as const) {
    const c = client({ sessionId: "saved" });
    const resume = c.start(caps);
    expect(resume).toMatchObject({ method, params: { sessionId: "saved", cwd: "/work" } });
    expect(outbound(c.ok(resume))).toMatchObject({
      method: "session/prompt",
      params: { sessionId: "saved" },
    });
  }
});

test("unsupported restoration requests a retry instead of silently starting a new session", () => {
  for (const agentCapabilities of [
    {},
    { sessionCapabilities: { load: {} } },
    { sessionCapabilities: { resume: null, load: null, close: null } },
  ]) {
    const c = client({ sessionId: "saved" });
    const parsed = c.ok(init, { protocolVersion: 1, agentCapabilities });
    expect(parsed).toMatchObject({
      ended: true,
      sessionMissing: true,
      error: expect.stringContaining("resuming"),
    });
    expect(parsed.control).toBeUndefined();
  }
});

test("a new session with null optional settings can still prompt", () => {
  const c = client();

  const fresh = c.ok(c.start(), {
    sessionId: "new",
    configOptions: null,
    modes: null,
    models: null,
  });

  expect(outbound(fresh)).toMatchObject({
    method: "session/prompt",
    params: { sessionId: "new" },
  });
});

test("only a missing or mismatched session invites a fresh-session retry", () => {
  const resume = { sessionCapabilities: { resume: {} } };

  for (const [caps, code, message, missing] of [
    [resume, -32002, "Introuvable", true],
    [{ loadSession: true }, -32002, "Introuvable", true],
    [resume, -32603, "Session not found", true],
    [resume, -32603, "Session does not belong to cwd", true],
    [resume, -32603, "Service overloaded", undefined],
  ] as const) {
    const c = client({ sessionId: "saved" });
    const { id } = c.start(caps);
    const result = c.receive({ id, error: { code, message } });
    expect(result).toMatchObject({ ended: true, error: message });
    expect(result.sessionMissing).toBe(missing);
  }
});

const settings = { mode: "plan", model: "pro", effort: "high" };

const config = (configId: string, value: string) => ({
  method: "session/set_config_option",
  params: { sessionId: "s", configId, value },
});

const select = (id: string, category: string, currentValue: string, ...values: string[]) => ({
  id,
  category,
  type: "select",
  currentValue,
  options: [
    { group: "main", name: "Main", options: values.map((value) => ({ value, name: value })) },
  ],
});

function unavailable(parsed: ParsedLine, setting: string) {
  expect(parsed.ended).toBe(true);
  expect(parsed.control).toBeUndefined();
  expect(parsed.error?.toLowerCase()).toContain(setting);
}

const selections = (mode: string, model: string, effort: string) => ({
  configOptions: [
    select("reasoning", "effort", effort, "low", "high"),
    select("engine", "model", model, "basic", "pro"),
    select("policy", "mode", mode, "edit", "plan"),
  ],
});

test("category selection uses agent-specific IDs when the model leaves the menu unchanged", () => {
  const c = client(settings);
  const mode = outbound(c.ok(c.start(), { sessionId: "s", ...selections("edit", "basic", "low") }));
  expect(mode).toMatchObject(config("policy", "plan"));
  const model = outbound(c.ok(mode, selections("plan", "basic", "low")));
  expect(model).toMatchObject(config("engine", "pro"));
  const effort = outbound(c.ok(model, selections("plan", "pro", "low")));
  expect(effort).toMatchObject(config("reasoning", "high"));
  expect(outbound(c.ok(effort, selections("plan", "pro", "high"))).method).toBe("session/prompt");
});

test("an active mode is skipped and changing models refreshes the effort selector", () => {
  const c = client(settings);

  const configOptions = [
    { id: "enabled", type: "boolean", currentValue: false },
    { id: "future", type: "range", currentValue: 3 },
    select("mode", "mode", "plan", "plan"),
    select("engine", "model", "basic", "basic", "pro"),
    select("old", "thought_level", "low", "low"),
  ];

  const model = outbound(c.ok(c.start(), { sessionId: "s", configOptions }));
  expect(model).toMatchObject(config("engine", "pro"));

  const changed = c.ok(model, {
    configOptions: [
      select("engine", "model", "pro", "basic", "pro"),
      select("reasoning_effort", "thought_level", "low", "low", "high"),
    ],
  });

  expect(outbound(changed)).toMatchObject(config("reasoning_effort", "high"));
});

test("a model switch cannot silently drop explicit effort or send a stale value", () => {
  for (const refreshed of [[], [select("depth", "thought_level", "low", "low")]]) {
    const c = client({ model: "pro", effort: "high" });

    const configOptions = [
      select("engine", "model", "basic", "basic", "pro"),
      select("depth", "thought_level", "low", "low", "high"),
    ];

    const model = outbound(c.ok(c.start(), { sessionId: "s", configOptions }));
    expect(model).toMatchObject(config("engine", "pro"));

    const changed = c.ok(model, {
      configOptions: [select("engine", "model", "pro", "basic", "pro"), ...refreshed],
    });

    unavailable(changed, "effort");
  }
});

test("unlisted models are never sent to modern or legacy agents", () => {
  for (const menu of [
    { configOptions: [select("engine", "model", "basic", "basic")] },
    { models: { currentModelId: "basic", availableModels: [{ modelId: "basic" }] } },
  ]) {
    const c = client({ model: "pro" });
    unavailable(c.ok(c.start(), { sessionId: "s", ...menu }), "model");
  }
});

for (const [setting, wanted, option] of [
  ["model", "pro", select("engine", "model", "basic", "basic", "pro")],
  ["effort", "high", select("depth", "thought_level", "low", "low", "high")],
] as const) {
  test(`a missing or substituted ${setting} acknowledgement cannot start a prompt`, () => {
    const configOptions = [option];

    for (const result of [{ configOptions }, {}]) {
      const c = client({ [setting]: wanted });
      const request = outbound(c.ok(c.start(), { sessionId: "s", configOptions }));
      expect(request).toMatchObject(config(option.id, wanted));
      unavailable(c.ok(request, result), setting);
    }
  });
}

test("explicit mode fails closed but a preference list can select an advertised alternative", () => {
  for (const [menu, method, params] of [
    [
      { configOptions: [{ id: "mode", options: [{ value: "accept-edits" }] }] },
      "session/set_config_option",
      { configId: "mode", value: "accept-edits" },
    ],
    [
      { modes: { availableModes: [{ id: "accept-edits" }] } },
      "session/set_mode",
      { modeId: "accept-edits" },
    ],
  ] as const) {
    const negotiate = (mode: string | string[]) => {
      const c = client({ mode });

      return c.ok(c.start(), { sessionId: "s", ...menu });
    };

    unavailable(negotiate("auto"), "mode");
    expect(outbound(negotiate(["auto", "accept-edits"]))).toMatchObject({ method, params });
  }

  const c = client({ mode: "plan" });
  unavailable(c.ok(c.start(), { sessionId: "s" }), "mode");
});

test("legacy agents can acknowledge advertised mode and model before prompting", () => {
  const session = {
    sessionId: "s",
    modes: { currentModeId: "edit", availableModes: [{ id: "edit" }, { id: "plan" }] },
    models: {
      currentModelId: "basic",
      availableModels: [{ modelId: "basic" }, { modelId: "pro" }],
    },
  };

  const c = client({ mode: "plan", model: "pro" });
  const mode = outbound(c.ok(c.start(), session));
  expect(mode).toMatchObject({ method: "session/set_mode", params: { modeId: "plan" } });
  const model = outbound(c.ok(mode));
  expect(model).toMatchObject({ method: "session/set_model", params: { modelId: "pro" } });
  expect(outbound(c.ok(model)).method).toBe("session/prompt");
});

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

it.live("missing and out-of-workspace images cannot leak as resource links", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const other = Context.get(yield* Layer.build(tempWorkspace("other")), Workspace);

    yield* ws.writeBytes("frame.PNG", Buffer.from(png, "base64"));
    yield* other.writeBytes("private.png", Buffer.from(png, "base64"));
    const file = `${ws.root}/frame.PNG`;
    const text = `${ws.root}/cutfac.yaml`;
    const images = [`${ws.root}/missing.jpg`, text, `${other.root}/private.png`, file];
    const preparedImages = yield* loadAcpImages(images);
    expect(preparedImages.files).toEqual([text, file]);
    expect([...preparedImages.inline.values()]).toEqual([
      { file, mimeType: "image/png", data: png },
    ]);
    expect(client({ preparedImages }).prompt().params["prompt"]).toEqual([
      { type: "text", text: "Cut" },
      { type: "resource_link", name: "cutfac.yaml", uri: Bun.pathToFileURL(text).href },
      { type: "resource_link", name: "frame.PNG", uri: Bun.pathToFileURL(file).href },
    ]);
  }),
);

it.live("four 9 MiB PNGs exceed the 30 MiB inline budget but retain the fourth as a link", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const bytes = Buffer.alloc(9 * 1024 * 1024);
    bytes.set(Buffer.from(png, "base64"));

    const images = yield* Effect.forEach(["a.png", "b.png", "c.png", "d.png"], (name) =>
      Effect.as(ws.writeBytes(name, bytes), `${ws.root}/${name}`),
    );

    const preparedImages = yield* loadAcpImages(images);
    expect(preparedImages.files).toEqual(images);
    expect([...preparedImages.inline.keys()]).toEqual(images.slice(0, 3));
    const prompt = client({ preparedImages }).prompt({ promptCapabilities: { image: true } });
    expect(prompt.params["prompt"]).toMatchObject([
      { type: "text" },
      { type: "image" },
      { type: "image" },
      { type: "image" },
      { type: "resource_link", name: "d.png" },
    ]);
  }),
);

test("inline payloads require both image support and bytes, preserving attachment order", () => {
  const file = "/work/one.png";
  const inline = { type: "image", mimeType: "image/png", data: "AQI=" };
  const images = [file, "/work/two frames.jpg"];

  for (const image of [true, false]) {
    const c = client({
      preparedImages: { files: images, inline: new Map([[file, { file, ...inline }]]) },
    });

    expect(c.prompt({ promptCapabilities: { image } }).params["prompt"]).toEqual([
      { type: "text", text: "Cut" },
      image ? inline : { type: "resource_link", uri: "file:///work/one.png", name: "one.png" },
      { type: "resource_link", uri: "file:///work/two%20frames.jpg", name: "two frames.jpg" },
    ]);
  }
});

const chunk = (text: string) => ({
  sessionUpdate: "agent_message_chunk",
  content: { type: "text", text },
});

test("session/load history never emits tools or contributes text to the new turn", () => {
  const c = client({ sessionId: "s" });
  const load = c.start({ loadSession: true });
  expect(load.method).toBe("session/load");
  expect(c.update(chunk("Old answer")).events).toEqual([]);
  const tool = { sessionUpdate: "tool_call", toolCallId: "old", title: "Read history" };
  expect(c.update(tool).events).toEqual([]);
  expect(c.update(chunk("Old tail")).events).toEqual([]);
  const loaded = c.ok(load);
  expect(loaded.events).toEqual([]);
  const prompt = outbound(loaded);
  expect(prompt.method).toBe("session/prompt");
  c.update(chunk("Live answer"));
  expect(c.ok(prompt, { stopReason: "end_turn" })).toMatchObject({
    ended: true,
    reply: "Live answer",
    events: [{ type: "text", text: "Live answer" }],
  });
});

test("only foreground answer text survives interleaved metadata, thoughts and unrelated sessions", () => {
  const c = client();
  const prompt = c.prompt();

  const updates = [
    c.update(chunk("All ")),
    c.update(chunk("foreign"), "other"),
    c.update({ ...chunk("nested"), _meta: { "opencode/child-session": "child" } }),
    c.update({ ...chunk("private"), sessionUpdate: "agent_thought_chunk" }),
    ...[
      "plan",
      "current_mode_update",
      "config_option_update",
      "available_commands_update",
      "usage_update",
    ].map((sessionUpdate) => c.update({ sessionUpdate })),
    c.update(chunk("done.")),
  ];

  expect(updates.flatMap((r) => r.events)).toEqual([]);
  expect(c.ok(prompt, { stopReason: "end_turn" })).toMatchObject({
    ended: true,
    reply: "All done.",
    events: [{ type: "text", text: "All done." }],
  });
});

test("non-success stop reasons never promote partial text to a completed reply", () => {
  for (const [stopReason, reason] of [
    ["cancelled", undefined],
    ["max_tokens", "token limit"],
    ["max_turn_requests", "turn limit"],
    ["refusal", "refused"],
    ["unexpected_stop", "unexpected_stop"],
  ] as const) {
    const c = client();
    const prompt = c.prompt();
    c.update(chunk("Wait"));
    const done = c.ok(prompt, { stopReason });
    expect(done).toMatchObject({ ended: true, events: [{ type: "text", text: "Wait" }] });
    expect(done.reply).toBeUndefined();

    if (reason === undefined) {
      expect(done.cancelled).toBe(true);
      expect(done.error).toBeUndefined();
    } else expect(done.error).toContain(reason);
  }
});
