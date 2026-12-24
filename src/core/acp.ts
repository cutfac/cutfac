import { pathToFileURL } from "node:url";

import { Effect, Option, type Schema } from "effect";

import { acpConfig } from "./acpConfig.ts";
import { type AcpRequestOptions, acpRequests } from "./acpRequests.ts";
import {
  ACP_MAX_INLINE_FILE_BYTES,
  ACP_MAX_INLINE_TOTAL_BYTES,
  ACP_PROTOCOL_VERSION,
  type AcpAgentCapabilities,
  type AcpAuthMethod,
  type AcpId,
  type AcpInlineImage,
  type AcpMcpServer,
  type AcpPreparedImages,
  type AcpSessionResult,
  acpRequest,
  decodeAcpId,
  decodeInitializeResult,
  decodeSessionResult,
  decodeSetConfigOptionResult,
} from "./acpSchema.ts";
import { acpUpdates } from "./acpUpdates.ts";
import type { AgentInvocation } from "./agentCommand.ts";
import { NOTHING, type ParsedLine, clamp, decodeObject, jsonLine, textOf } from "./agentParse.ts";
import type { McpLaunch } from "./agents.ts";
import { Workspace } from "./workspace.ts";

export interface AcpClientOptions {
  readonly agentTitle: string;
  readonly newSessionId: string;
  readonly sessionId: string | undefined;
  readonly prompt: string;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly mode?: string | ReadonlyArray<string> | undefined;
  readonly preparedImages?: AcpPreparedImages | undefined;
  readonly mcpServers?: ReadonlyArray<AcpMcpServer> | undefined;
  readonly authMethod?: ((methods: ReadonlyArray<AcpAuthMethod>) => string | undefined) | undefined;
  readonly requiredAuthError?: string | undefined;
  readonly isSessionAuthError?: (error: Schema.JsonObject) => boolean;
  readonly signInCommand?: string;
  readonly disallowAlways?: AcpRequestOptions["disallowAlways"];
  readonly mcpDispatcher?: string | undefined;
}

export function acpMcpServers(launch: McpLaunch | undefined): ReadonlyArray<AcpMcpServer> {
  return launch === undefined
    ? []
    : [{ name: "cutfac", command: launch.command, args: [...launch.args], env: [] }];
}

const mimeTypes = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
]);

export const loadAcpImages = Effect.fn("acp.loadImages")(function* (
  files: ReadonlyArray<string>,
): Effect.fn.Return<AcpPreparedImages, never, Workspace> {
  const ws = yield* Workspace;
  const inline = new Map<string, AcpInlineImage>();
  const validFiles: string[] = [];
  const budget = { totalBytes: 0 };

  const fits = (size: number) =>
    size <= ACP_MAX_INLINE_FILE_BYTES && budget.totalBytes + size <= ACP_MAX_INLINE_TOTAL_BYTES;

  for (const file of new Set(files)) {
    yield* Effect.gen(function* () {
      const rel = ws.rel(file);
      const safe = yield* ws.regularFile(rel);
      const stat = yield* ws.stat(rel);
      validFiles.push(file);
      const mimeType = mimeTypes.get(file.slice(file.lastIndexOf(".")).toLowerCase());

      if (mimeType === undefined || !fits(stat.size)) return;
      const bytes = yield* ws.peekBytes(safe, ACP_MAX_INLINE_FILE_BYTES + 1);

      if (!fits(bytes.length)) return;
      inline.set(file, { file, mimeType, data: Buffer.from(bytes).toString("base64") });
      budget.totalBytes += bytes.length;
    }).pipe(Effect.ignore);
  }

  return { files: validFiles, inline };
});

function prompt(options: AcpClientOptions, inline: boolean): Schema.JsonObject[] {
  const files = options.preparedImages?.files ?? [];

  const images = files.map((file): Schema.JsonObject => {
    const img = inline ? options.preparedImages?.inline.get(file) : undefined;

    return img === undefined
      ? {
          type: "resource_link",
          uri: pathToFileURL(file).href,
          name: file.split(/[\\/]/).at(-1) ?? "image",
        }
      : { type: "image", mimeType: img.mimeType, data: img.data };
  });

  return [{ type: "text", text: options.prompt }, ...images];
}

const INIT = 1;

const SESSION = 2;

const PROMPT = 5;

const AUTH = 6;

const nested = (value: Schema.JsonObject, key: string): Schema.JsonObject =>
  Option.getOrElse(decodeObject(value[key]), () => ({}));

const fail = (error: string, signedOut = false): ParsedLine => ({
  events: [],
  ended: true,
  error,
  signedOut: signedOut || undefined,
});

function finish(agent: string, stop: string | undefined, reply: string): ParsedLine {
  switch (stop) {
    case "end_turn":
      return { events: [], ended: true, reply };
    case "cancelled":
      return { events: [], ended: true, cancelled: true };
    case "max_tokens":
      return fail(`${agent} reached its token limit before finishing.`);
    case "max_turn_requests":
      return fail(`${agent} reached its turn limit before finishing.`);
    case "refusal":
      return fail(`${agent} refused to complete the request.`);
    default:
      return fail(
        `${agent} stopped: ${stop !== undefined && /^[a-z_]{1,64}$/.test(stop) ? stop : "unknown reason"}`,
      );
  }
}

export function acpReader(options: AcpClientOptions): AgentInvocation["parse"] & {
  cancel(): readonly string[];
} {
  const { agentTitle } = options;
  const requests = acpRequests(options.newSessionId, options);
  const updates = acpUpdates(agentTitle, options.mcpDispatcher);
  const config = acpConfig(options);

  const state = {
    sealed: false,
    session: options.sessionId,
    expected: INIT,
    cwd: "",
    inline: false,
    start: "session/new",
  };

  function cancel(): readonly string[] {
    if (state.sealed || state.expected !== PROMPT) return [];
    state.sealed = true;

    return [
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/cancel",
        params: { sessionId: state.session },
      }) + "\n",
      ...requests.cancelAll(),
    ];
  }

  function seal(parsed: ParsedLine): ParsedLine {
    state.sealed = true;
    const lines = requests.cancelAll();

    return lines.length > 0 ? { ...parsed, control: { kind: "reply", lines } } : parsed;
  }

  function send(
    id: number,
    method: string,
    params: Readonly<Record<string, Schema.Json | undefined>>,
  ): ParsedLine {
    state.expected = id;

    return { events: [], control: { kind: "reply", lines: [acpRequest(id, method, params)] } };
  }

  function start() {
    const mcpServers = (options.mcpServers ?? []).map((server): Schema.JsonObject => {
      if ("command" in server) return server;
      const { headers, ...http } = server;

      return headers === undefined ? http : { ...http, headers };
    });

    return send(SESSION, state.start, { cwd: state.cwd, sessionId: options.sessionId, mcpServers });
  }

  function initialize(result: Schema.JsonObject, root: string | undefined): ParsedLine {
    const init = Option.getOrUndefined(decodeInitializeResult(result));

    if (init?.protocolVersion !== ACP_PROTOCOL_VERSION || root === undefined || root.trim() === "")
      return fail(`${agentTitle} could not start ACP. Update ${agentTitle} and try again.`);
    state.cwd = root;
    const caps: AcpAgentCapabilities = init.agentCapabilities ?? {};
    state.inline = caps.promptCapabilities?.image === true;

    if (options.sessionId !== undefined) {
      if (caps.sessionCapabilities?.resume != null) state.start = "session/resume";
      else if (caps.loadSession === true) state.start = "session/load";
      else
        return {
          ...fail(`${agentTitle} does not support resuming sessions.`),
          sessionMissing: true,
        };
    }

    const advertised = init.authMethods ?? [];

    const methods = advertised.filter(
      (m) =>
        (m.type === undefined || m.type === "agent") &&
        !advertised.some((other) => other !== m && other.id === m.id),
    );

    const methodId = options.authMethod?.(methods);

    if (methodId !== undefined && methodId !== "" && methods.some((m) => m.id === methodId))
      return send(AUTH, "authenticate", { methodId });

    return options.requiredAuthError === undefined ? start() : fail(options.requiredAuthError);
  }

  function nextStep(result: AcpSessionResult): ParsedLine {
    const step = config.next(result);
    const sessionId = state.session;

    switch (step.kind) {
      case "error":
        return fail(step.message);
      case "send":
        return send(step.id, step.method, { sessionId, ...step.params });
      case "prompt":
        return send(PROMPT, "session/prompt", { sessionId, prompt: prompt(options, state.inline) });
    }
  }

  function failure(id: AcpId, error: Schema.JsonObject): ParsedLine {
    const message = textOf(error, "message") ?? "";

    const reason =
      message !== "" && !/^\s*[[{]|[\r\n]/.test(message)
        ? clamp(message)
        : `${agentTitle} request failed`;

    const signedOut =
      id === AUTH ||
      (id === SESSION && options.isSessionAuthError?.(error) === true) ||
      error["code"] === -32000 ||
      /auth(entication)? required|unauthorized|unauthenticated|sign in|login required|not logged in/i.test(
        reason,
      );

    if (signedOut && options.requiredAuthError !== undefined)
      return fail(options.requiredAuthError);

    if (signedOut)
      return options.signInCommand === undefined
        ? fail(reason, true)
        : fail(
            `${agentTitle} needs you to sign in. Run ${options.signInCommand} and try again.`,
            true,
          );

    if (
      id === SESSION &&
      options.sessionId !== undefined &&
      (error["code"] === -32002 ||
        /session not found|does not belong to cwd|unknown session|no such session|invalid session/i.test(
          reason,
        ))
    )
      return { ...fail(reason), sessionMissing: true };

    return fail(reason);
  }

  const invalid = () => fail(`${agentTitle} returned an invalid ACP response. Try again.`);

  function response(id: AcpId, message: Schema.JsonObject, root: string | undefined): ParsedLine {
    if (message["error"] !== undefined)
      return message["result"] === undefined ? failure(id, nested(message, "error")) : invalid();
    const result = Option.getOrUndefined(decodeObject(message["result"]));

    if (result === undefined) return invalid();

    if (
      state.session !== undefined &&
      result["sessionId"] !== undefined &&
      result["sessionId"] !== state.session
    )
      return {
        ...fail(`${agentTitle} returned a different session.`),
        sessionMissing: id === SESSION || undefined,
      };

    switch (id) {
      case INIT:
        return initialize(result, root);
      case AUTH:
        return start();
      case PROMPT: {
        const { events, reply } = updates.drain();

        return { ...finish(agentTitle, textOf(result, "stopReason"), reply), events };
      }

      default: {
        const decoded = Option.getOrUndefined(decodeSessionResult(result));

        if (decoded === undefined) return invalid();

        if (id !== SESSION) return nextStep(decoded);
        state.session = options.sessionId ?? decoded.sessionId ?? undefined;

        if (state.session === undefined || state.session.trim() === "")
          return fail(`${agentTitle} returned no session.`);

        return { ...nextStep(decoded), sessionId: state.session };
      }
    }
  }

  function parse(line: string, root: string | undefined): ParsedLine {
    if (state.sealed) return NOTHING;
    const decoded = jsonLine(line);

    if (Option.isNone(decoded)) return NOTHING;
    const message = decoded.value;
    const method = textOf(message, "method");
    const id = Option.getOrUndefined(decodeAcpId(message["id"]));

    if (message["jsonrpc"] !== undefined && message["jsonrpc"] !== "2.0") return NOTHING;

    if (method === undefined) {
      if (id !== state.expected || message["method"] !== undefined) return NOTHING;
      const parsed = response(id, message, root);

      return parsed.ended === true ? seal(parsed) : parsed;
    }

    if (message["result"] !== undefined || message["error"] !== undefined) return NOTHING;
    const params = nested(message, "params");
    const live = state.expected === PROMPT;

    if (id !== undefined)
      return requests.request(id, method, params, root, live ? state.session : undefined);

    if (message["id"] !== undefined) return NOTHING;

    if (method === "$/cancel_request") return requests.cancel(params);

    if (
      method !== "session/update" ||
      state.session === undefined ||
      params["sessionId"] !== state.session
    )
      return NOTHING;
    const update = nested(params, "update");

    if (nested(update, "_meta")["opencode/child-session"] !== undefined) return NOTHING;

    if (live) return updates.receive(update, root);

    if (state.expected === INIT || state.expected === AUTH || state.expected === SESSION)
      return NOTHING;

    if (
      update["sessionUpdate"] === "current_mode_update" &&
      config.modeChanged(textOf(update, "currentModeId"))
    )
      return seal(
        fail(`${agentTitle} changed the selected mode. Choose another mode and try again.`),
      );

    if (update["sessionUpdate"] === "config_option_update") {
      const result = decodeSetConfigOptionResult(update);

      if (Option.isNone(result) || result.value.configOptions == null)
        return seal(fail(`${agentTitle} returned invalid configuration options.`));
      const mismatch = config.refresh(result.value);

      if (Option.isSome(mismatch))
        return seal(
          fail(
            `${agentTitle} changed the selected ${mismatch.value}. Choose another and try again.`,
          ),
        );
    }

    return updates.metadata(update);
  }

  return Object.assign(parse, { cancel });
}
