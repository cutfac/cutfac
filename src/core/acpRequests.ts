import { Option, Schema } from "effect";

import { acpForm } from "./acpForms.ts";
import {
  type AcpId,
  acpError,
  acpResult,
  decodeAcpId,
  decodePermissionParams,
} from "./acpSchema.ts";
import {
  type AgentRequest,
  NOTHING,
  type ParsedLine,
  UNSUPPORTED,
  decodeObject,
  shownText,
} from "./agentParse.ts";
import { answers } from "./approval.ts";

export interface AcpRequestOptions {
  readonly agentTitle: string;
  readonly disallowAlways?:
    | ((toolCall: {
        readonly name?: string | undefined;
        readonly title?: string | undefined;
        readonly kind?: string | undefined;
      }) => boolean)
    | undefined;
}

const ask = (request: AgentRequest): ParsedLine => ({
  events: [],
  control: { kind: "ask", request },
});

const reply = (line: string): ParsedLine => ({
  events: [],
  control: { kind: "reply", lines: [line] },
});

export function acpCancelLine(id: AcpId, method: string): string {
  switch (method) {
    case "session/request_permission":
      return acpResult(id, { outcome: { outcome: "cancelled" } });
    case "elicitation/create":
      return acpResult(id, { action: "cancel" });
    default:
      return acpError(id, -32800, "Request cancelled");
  }
}

const decodeArgument = Schema.decodeUnknownOption(
  Schema.Union([Schema.String, Schema.Array(Schema.String)]),
);

function detailOf(raw: Schema.JsonObject, paths: readonly string[], root: string | undefined) {
  const lines = new Set<string>();
  const nested = Option.toArray(decodeObject(raw["arguments"]));

  for (const input of [raw, ...nested]) {
    const values = (key: string) => Option.toArray(decodeArgument(input[key])).flat();
    const command = values("command");

    if (command.length > 0) lines.add([...command, ...values("args")].join(" "));

    for (const key of ["file_path", "filePath", "path", "paths", "pattern", "url"]) {
      for (const path of values(key)) lines.add(shownText(path, root));
    }
  }

  for (const path of paths) lines.add(shownText(path, root));

  return [...lines].filter((line) => line.trim() !== "").join("\n") || undefined;
}

const MAX_REVIEW_BYTES = 64 * 1024;

export function handleAcpRequest(
  id: AcpId,
  method: string,
  params: Schema.JsonObject,
  root: string | undefined,
  requestID: string,
  options: AcpRequestOptions,
): ParsedLine {
  const cancel = acpCancelLine(id, method);

  if (method !== "elicitation/create" && method !== "session/request_permission")
    return reply(acpError(id, -32601, UNSUPPORTED));

  if (Buffer.byteLength(JSON.stringify(params)) > MAX_REVIEW_BYTES) return reply(cancel);

  if (method === "elicitation/create") {
    const form = acpForm(id, params, requestID, cancel);

    return Option.isSome(form) ? ask(form.value) : reply(cancel);
  }

  const parsed = decodePermissionParams(params);

  if (Option.isNone(parsed)) return reply(cancel);
  const { toolCall: call, options: choices } = parsed.value;

  if (
    choices.length === 0 ||
    choices.some((o) => o.optionId.trim() === "") ||
    new Set(choices.map((o) => o.optionId)).size !== choices.length
  )
    return reply(cancel);
  const option = (kind: string) => choices.find((o) => o.kind === kind)?.optionId;
  const once = option("allow_once");

  const name = call.name?.trim() || undefined;
  const title = call.title?.trim() === "" ? undefined : (call.title ?? undefined);

  const detail = detailOf(
    Option.getOrElse(decodeObject(call.rawInput), () => ({
      command: Option.getOrNull(decodeArgument(call.rawInput)),
    })),
    call.locations?.map((location) => location.path) ?? [],
    root,
  );

  if (name === undefined && title === undefined && detail === undefined) return reply(cancel);

  const disallowed =
    /send[_ -]?feedback/i.test(`${name ?? ""} ${title ?? ""}`) ||
    options.disallowAlways?.({
      name,
      title: call.title ?? undefined,
      kind: call.kind ?? undefined,
    });

  const always = disallowed === true ? undefined : option("allow_always");
  const deny = option("reject_once");

  return ask({
    approval: {
      id: requestID,
      tool: name ?? (call.kind?.trim() || options.agentTitle),
      title: title ?? name,
      kind:
        call.kind === "execute" || name === "shell" || name === "run_command"
          ? "command"
          : call.kind === "edit"
            ? "edit"
            : "tool",
      detail,
      once: once !== undefined,
      always: always !== undefined,
      rules: [],
    },
    answer: (answer) => {
      if (answer !== "allow" && answer !== "always" && answer !== "deny") return cancel;
      const optionId = { allow: once, always, deny }[answer];

      return optionId === undefined
        ? cancel
        : acpResult(id, { outcome: { outcome: "selected", optionId } });
    },
  });
}

const numericId = Schema.is(Schema.Finite);

const rpcKey = (id: AcpId) => (numericId(id) ? `n:${id}` : `s:${id}`);

export function acpRequests(newSessionId: string, options: AcpRequestOptions) {
  const seen = new Set<AcpId>();
  const pendingRpcs = new Map<AcpId, { approvalId: string; cancelLine: string }>();

  function request(
    id: AcpId,
    method: string,
    params: Schema.JsonObject,
    root: string | undefined,
    activeSession: string | undefined,
  ): ParsedLine {
    if (seen.has(id)) return NOTHING;
    seen.add(id);

    if (
      (method === "session/request_permission" || method === "elicitation/create") &&
      (activeSession === undefined ||
        activeSession.trim() === "" ||
        params["sessionId"] !== activeSession)
    )
      return reply(acpCancelLine(id, method));

    const parsed = handleAcpRequest(
      id,
      method,
      params,
      root,
      `acp-${newSessionId}-${rpcKey(id)}`,
      options,
    );

    if (parsed.control?.kind !== "ask") return parsed;
    const { approval, answer } = parsed.control.request;

    const entry = {
      approvalId: approval.id,
      cancelLine: acpCancelLine(id, method),
    };

    pendingRpcs.set(id, entry);

    return ask({
      approval,
      answer: (a) => {
        if (!pendingRpcs.delete(id)) return "";

        return answers(approval, a) ? answer(a) : entry.cancelLine;
      },
    });
  }

  function cancel(params: Schema.JsonObject): ParsedLine {
    const id = Option.getOrUndefined(
      Option.orElse(decodeAcpId(params["requestId"]), () => decodeAcpId(params["id"])),
    );

    if (id === undefined) return NOTHING;
    const entry = pendingRpcs.get(id);

    if (entry === undefined) return NOTHING;
    pendingRpcs.delete(id);

    return {
      events: [],
      control: { kind: "cancel", id: entry.approvalId, lines: [entry.cancelLine] },
    };
  }

  function cancelAll(): readonly string[] {
    const lines = Array.from(pendingRpcs.values(), (entry) => entry.cancelLine);
    pendingRpcs.clear();

    return lines;
  }

  return { request, cancel, cancelAll };
}
