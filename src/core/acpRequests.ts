import { Option, Schema } from "effect";

import { acpForm } from "./acpForms.ts";
import {
  type McpCallInspection,
  inspectMcpPermission,
  mcpEvidenceLines,
  mcpNotices,
} from "./acpMcpInspect.ts";
import {
  type AcpId,
  acpError,
  acpResult,
  decodeAcpId,
  decodePermissionParams,
  hasMcpInputSignal,
} from "./acpSchema.ts";
import { commandOf, decodeArgument, toolLines } from "./acpToolDetail.ts";
import {
  type AgentRequest,
  NOTHING,
  type ParsedLine,
  UNSUPPORTED,
  decodeObject,
  shownText,
} from "./agentParse.ts";
import { type Approval, type ApprovalKind, type ApprovalNotice, answers } from "./approval.ts";

export interface AcpRequestOptions {
  readonly agentTitle: string;
  readonly disallowAlways?:
    | ((toolCall: {
        readonly name?: string | undefined;
        readonly title?: string | undefined;
        readonly kind?: string | undefined;
      }) => boolean)
    | undefined;
  readonly mcpDispatcher?: string | undefined;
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

function detailOf(raw: Schema.JsonObject, paths: readonly string[], root: string | undefined) {
  const lines: string[] = [];
  const nested = Option.toArray(decodeObject(raw["arguments"]));

  for (const input of [raw, ...nested]) {
    lines.push(...Option.toArray(commandOf(input)));

    for (const key of ["file_path", "filePath", "path", "paths", "pattern", "url"]) {
      for (const path of Option.toArray(decodeArgument(input[key])).flat())
        lines.push(shownText(path, root));
    }
  }

  return toolLines([...lines, ...paths.map((path) => shownText(path, root))]) || undefined;
}

function mcpKind(
  inspection: McpCallInspection,
  callKind: string | null | undefined,
  authoritative: boolean,
): ApprovalKind {
  const cleanMcp =
    authoritative &&
    inspection.target.status === "valid" &&
    !inspection.hasCommandField &&
    !inspection.hasAddressField &&
    !inspection.hasUnrecognized &&
    inspection.args !== "conflicting" &&
    inspection.args !== "invalid";

  if (inspection.hasCommandField) return "command";

  if (cleanMcp) return callKind === "edit" ? "edit" : "mcp";

  if (callKind === "execute") return "command";

  if (callKind === "edit") return "edit";

  if (inspection.hasAddressField) return "network";

  return "tool";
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
  const dispatcher = options.mcpDispatcher !== undefined && name === options.mcpDispatcher;

  const rawToolCall = Option.getOrElse(
    decodeObject(params["toolCall"]),
    (): Schema.JsonObject => ({}),
  );

  const rawInputObj = Option.getOrUndefined(decodeObject(call.rawInput));

  const suspectedDispatcher =
    options.mcpDispatcher !== undefined &&
    !dispatcher &&
    name === undefined &&
    ((rawInputObj !== undefined && hasMcpInputSignal(rawInputObj)) ||
      hasMcpInputSignal(rawToolCall));

  const restricted = dispatcher || suspectedDispatcher;

  const locations = call.locations?.map((location) => location.path) ?? [];
  let detail: string | undefined;
  let kind: ApprovalKind;
  let network = false;
  let notices: ReadonlyArray<ApprovalNotice> = [];

  if (restricted) {
    const { inspection, paths } = inspectMcpPermission(
      params,
      call.rawInput,
      locations,
      root,
      dispatcher,
    );

    const targetLine =
      dispatcher && inspection.target.status === "valid" ? [inspection.target.label] : [];

    detail = toolLines([...targetLine, ...mcpEvidenceLines(inspection), ...paths]) || undefined;
    notices = mcpNotices(inspection);
    kind = mcpKind(inspection, call.kind, dispatcher);
    network = inspection.hasAddressField;
  } else {
    const raw = Option.getOrElse(decodeObject(call.rawInput), (): Schema.JsonObject => ({
      command: Option.getOrNull(decodeArgument(call.rawInput)),
    }));

    detail = detailOf(raw, locations, root);
    kind =
      call.kind === "execute" || name === "shell" || name === "run_command"
        ? "command"
        : call.kind === "edit"
          ? "edit"
          : "tool";
  }

  if (!restricted && name === undefined && title === undefined && detail === undefined)
    return reply(cancel);

  const disallowed =
    /send[_ -]?feedback/i.test(`${name ?? ""} ${title ?? ""}`) ||
    options.disallowAlways?.({
      name,
      title: call.title ?? undefined,
      kind: call.kind ?? undefined,
    }) ||
    restricted;

  const always = disallowed === true ? undefined : option("allow_always");
  const deny = option("reject_once");
  const approvalTitle = restricted ? undefined : (title ?? name);

  let approval: Approval = {
    id: requestID,
    tool: name ?? (call.kind?.trim() || options.agentTitle),
    kind,
    once: once !== undefined,
    always: always !== undefined,
    rules: [],
  };

  if (approvalTitle !== undefined) approval = { ...approval, title: approvalTitle };

  if (detail !== undefined) approval = { ...approval, detail };

  if (network) approval = { ...approval, network: true };

  if (notices.length > 0) approval = { ...approval, notices };

  return ask({
    approval,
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
