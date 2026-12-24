// The fake child is its own entry point and provides its workspace and Bun services.
// @effect-diagnostics strictEffectProvide:off
import { BunServices } from "@effect/platform-bun";
import { Effect, Exit, Layer, Option, Schema, Stdio, Stream } from "effect";

import { getItem } from "../src/core/itemRead.ts";
import { Workspace } from "../src/core/workspace.ts";

const sessionId = "fixture-session";

const rpcId = Schema.Union([Schema.String, Schema.Finite]);

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      jsonrpc: Schema.Literal("2.0"),
      id: Schema.optionalKey(rpcId),
      method: Schema.optionalKey(Schema.String),
      params: Schema.optionalKey(Schema.JsonObject),
      result: Schema.optionalKey(
        Schema.Struct({
          action: Schema.optionalKey(Schema.String),
          outcome: Schema.optionalKey(
            Schema.Struct({ outcome: Schema.String, optionId: Schema.optionalKey(Schema.String) }),
          ),
        }),
      ),
    }),
  ),
);

const serverList = Schema.decodeUnknownOption(
  Schema.Array(Schema.Struct({ command: Schema.String, args: Schema.Array(Schema.String) })),
);

const owner = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ item: Schema.String, request: Schema.String, run: Schema.String }),
  ),
);

const scopedServer = Effect.fnUntraced(function* (params: Schema.JsonObject) {
  const ws = yield* Workspace;
  const servers = serverList(params["mcpServers"]);

  if (Option.isNone(servers) || servers.value.length !== 1 || params["cwd"] !== ws.root)
    return false;
  const server = servers.value[0];

  if (server?.command !== "/fixture/cutfac") return false;

  const { args } = server;
  const values = (flag: string) => args.filter((_, i) => args[i - 1] === flag);
  const roots = values("--workspace");
  const runs = values("--run");
  const token = owner(runs[0]);
  const item = yield* getItem("clip");
  const current = item.doc.feedback.at(-1);

  if (!current?.run) return false;

  return (
    args.includes("mcp") &&
    args.includes("--no-feedback") &&
    roots.length === 1 &&
    roots[0] === ws.root &&
    runs.length === 1 &&
    Option.isSome(token) &&
    token.value.item === item.id &&
    token.value.request === current.id &&
    token.value.run === current.run.id &&
    current.run.owned === true &&
    current.run.status === "running"
  );
});

const promptBlocks = Schema.decodeUnknownOption(
  Schema.Array(Schema.Struct({ text: Schema.String })),
);

const recordRecovery = Effect.fnUntraced(function* (prompt: Schema.Json | undefined) {
  const ws = yield* Workspace;
  const blocks = promptBlocks(prompt);
  const body = Option.isSome(blocks) ? blocks.value.map((part) => part.text).join("") : "";
  const repeated = yield* ws.exists(".fresh-prompt");
  yield* ws.writeText(
    ".fresh-prompt",
    JSON.stringify({
      repeated,
      user: body.includes("Keep the amber sky"),
      reply: body.includes("Locked the sepia grade"),
      unrelated: body.includes("other-provider"),
      oversized: body.includes("z".repeat(24_001)),
    }),
  );
});

function select(id: string, name: string, currentValue: string, choices: string[]) {
  return {
    id,
    name,
    category: id,
    type: "select",
    currentValue,
    options: choices.map((value) => ({ value, name: value })),
  };
}

type PeerMessage =
  | { id?: string | number; method: string; params: Schema.JsonObject }
  | { id: string | number | undefined; result: Schema.JsonObject }
  | { id: string | number | undefined; error: { code: number; message: string } };

function send(message: PeerMessage) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}

function text(content: string) {
  send({
    method: "session/update",
    params: {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: content } },
    },
  });
}

const peer = Effect.gen(function* () {
  const ws = yield* Workspace;
  const turn = process.argv[3];
  const stopping = turn === "stop";
  const stale = turn === "stale";
  const resume = turn === "resume";

  const configOptions = [
    select("mode", "Session mode", "plan", ["plan", "accept-edits", "auto"]),
    select("model", "Model", "gemini-flash", ["gemini-flash", "gemini-pro"]),
    select("thought_level", "Thinking level", "medium", ["low", "medium", "high"]),
  ];

  const state = {
    initialized: false,
    authenticated: false,
    opened: false,
    prompt: Option.none<string | number>(),
  };

  const receipts: string[] = [];
  const reject = Effect.fail("Invalid fixture exchange");

  const receive = Effect.fnUntraced(function* (line: string) {
    const message = decode(line);

    if (Option.isNone(message)) return yield* reject;
    const { id, method, result } = message.value;
    const params: Schema.JsonObject = message.value.params ?? {};
    const reply = (value: Schema.JsonObject) => send({ id, result: value });
    const sameSession = params["sessionId"] === sessionId;

    if (method === "initialize") {
      if (state.initialized) return yield* reject;
      state.initialized = true;
      reply({
        protocolVersion: 1,
        agentInfo: { name: "Antigravity", version: "1.6.4" },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: resume ? { resume: {} } : {},
        },
        authMethods: [
          { id: "oauth-personal", name: "Sign in with Google" },
          { id: "gemini-api-key", name: "Gemini API key" },
          { id: "agent-platform", name: "Agent Platform" },
        ],
      });

      return;
    }

    if (method === "authenticate") {
      if (turn === "unknown") {
        yield* ws.writeText(".auth-attempt", "unexpected");

        return yield* reject;
      }

      if (
        !state.initialized ||
        state.authenticated ||
        id === undefined ||
        Object.keys(params).length !== 1 ||
        params["methodId"] !== "oauth-personal"
      )
        return yield* reject;
      state.authenticated = true;
      reply({ _meta: { tier: "fixture-tier" } });

      return;
    }

    if (method === "session/new" || method === "session/load" || method === "session/resume") {
      if (!state.authenticated) {
        if (turn === "unknown" && method === "session/new")
          yield* ws.writeText(".new-refused", "refused");
        send({ id, error: { code: -32603, message: "Failed to start Antigravity conversation" } });

        return;
      }

      const recovering = stale && (yield* ws.exists(".restore-attempt"));
      const fresh = turn === "first" || recovering;
      const restoring = stale ? params["sessionId"] === "expired" : sameSession;
      const restoreMethod = resume ? "session/resume" : "session/load";

      if (
        state.opened ||
        (fresh ? method !== "session/new" : method !== restoreMethod || !restoring) ||
        !(yield* scopedServer(params))
      )
        return yield* reject;

      if (stale && !recovering) {
        yield* ws.writeText(".restore-attempt", "expired");
        send({ id, error: { code: -32002, message: "Session not found" } });

        return;
      }

      state.opened = true;

      if (method === "session/load") text("Replayed history.");
      reply(fresh ? { sessionId, configOptions } : { configOptions });

      return;
    }

    if (!state.opened) return yield* reject;

    if (method === "session/set_config_option") {
      const menu = configOptions.find((entry) => entry.id === params["configId"]);
      const choice = menu?.options.find((entry) => entry.value === params["value"]);

      if (!sameSession || !menu || !choice) return yield* reject;
      menu.currentValue = choice.value;
      reply({ configOptions });

      return;
    }

    if (method === "session/prompt") {
      if (stale && sameSession && id !== undefined) {
        yield* recordRecovery(params["prompt"]);
        text("Restored preview.");
        reply({ stopReason: "end_turn" });

        return;
      }

      if ((yield* ws.readText(".prompt-seen")) !== "") return yield* reject;
      yield* ws.writeText(".prompt-seen", "seen");

      const settings = configOptions.map((entry) => entry.currentValue).join("/");
      const wanted = turn === "first" ? "accept-edits/gemini-pro/high" : "auto/gemini-pro/low";

      if (!sameSession || id === undefined || settings !== wanted) return yield* reject;
      state.prompt = Option.some(id);
      send({
        id: 41,
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { toolCallId: "preview", title: "Render preview", kind: "execute" },
          options: [
            { kind: "allow_once", optionId: "preview-once", name: "Allow once" },
            { kind: "reject_once", optionId: "skip", name: "Deny" },
          ],
        },
      });

      if (stopping)
        send({
          id: "41",
          method: "elicitation/create",
          params: {
            sessionId,
            mode: "form",
            message: "Which title?",
            requestedSchema: { type: "object", properties: { title: { type: "string" } } },
          },
        });

      return;
    }

    if (Option.isNone(state.prompt)) return yield* reject;

    if (!stopping) {
      if (
        id !== 41 ||
        result?.outcome?.outcome !== "selected" ||
        result.outcome.optionId !== "preview-once"
      )
        return yield* reject;
      text(resume ? "Resumed preview." : turn === "first" ? "First preview." : "Second preview.");
      send({ id: state.prompt.value, result: { stopReason: "end_turn" } });

      return;
    }

    // Deliberately never finish the prompt: Stop must not depend on a cooperative agent.
    if (method === "session/cancel" && id === undefined && sameSession)
      receipts.push("session/cancel");
    else if (method === undefined && id === 41 && result?.outcome?.outcome === "cancelled")
      receipts.push("permission:cancelled");
    else if (method === undefined && id === "41" && result?.action === "cancel")
      receipts.push("form:cancel");
    else receipts.push("unexpected");
    yield* ws.writeText(".stop-receipts", receipts.join("\n"));
  });

  const stdio = yield* Stdio.Stdio;
  yield* stdio.stdin.pipe(Stream.decodeText(), Stream.splitLines, Stream.runForEach(receive));
});

const root = process.argv[2];

if (import.meta.main && root !== undefined) {
  const services = Workspace.layer(root).pipe(Layer.provideMerge(BunServices.layer));
  const exit = await Effect.runPromiseExit(Effect.provide(peer, services));

  if (Exit.isFailure(exit)) {
    process.stderr.write("Fake agent rejected the exchange.\n");
    process.exitCode = 1;
  }
}
