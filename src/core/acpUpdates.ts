import { Option, Schema } from "effect";

import { selectedMode } from "./acpConfig.ts";
import { inspectMcpInput, mcpEvidenceLines } from "./acpMcpInspect.ts";
import { decodeLocations, decodeSetConfigOptionResult, mcpTarget } from "./acpSchema.ts";
import { safeDispatcherLocation, toolLines } from "./acpToolDetail.ts";
import {
  NOTHING,
  type ParsedLine,
  type RunEvent,
  clamp,
  clampDetail,
  decodeObject,
  shownText,
  textOf,
  toolDetail,
} from "./agentParse.ts";

const nested = (value: Schema.JsonObject, key: string): Schema.JsonObject =>
  Option.getOrElse(decodeObject(value[key]), () => ({}));

const decodePlan = Schema.decodeUnknownOption(
  Schema.Array(Schema.Struct({ status: Schema.Literals(["completed", "pending", "in_progress"]) })),
);

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const decodeUsage = Schema.decodeUnknownOption(Schema.Struct({ used: count, size: count }));

const decodeCommands = Schema.decodeUnknownOption(
  Schema.Array(Schema.Struct({ name: Schema.String })),
);

type BufferedTool = {
  readonly label: string;
  readonly dispatcher: boolean | undefined;
  readonly target: string | undefined;
  readonly detail: string | undefined;
  readonly ordinaryDetail: string | undefined;
};

const safeName = (name: string) => /^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,63}$/u.test(name);

function modeEvent(mode: string | null | undefined): ParsedLine {
  return mode != null && safeName(mode) ? { events: [{ type: "session", mode }] } : NOTHING;
}

const compaction = { started: "running", completed: "done", failed: "failed" } as const;

function restrictedLocations(
  locations: ReadonlyArray<{ readonly path: string }>,
  root: string | undefined,
) {
  const addresses: string[] = [];
  let fallbackPath: string | undefined;

  for (const entry of locations) {
    const loc = safeDispatcherLocation(entry.path, root);

    if (loc.kind === "address") addresses.push(loc.value);
    else if (loc.kind === "path" && fallbackPath === undefined) fallbackPath = clamp(loc.value);
  }

  return { addresses, fallbackPath };
}

function restrictedDetail(
  raw: Schema.JsonObject,
  locationAddresses: readonly string[],
  root: string | undefined,
) {
  const inspection = inspectMcpInput(raw);
  const shownCommands = new Set(inspection.commands);

  const detail = toolLines([
    ...mcpEvidenceLines(inspection).map((line) =>
      shownCommands.has(line) ? clampDetail(line, root) : clamp(line),
    ),
    ...locationAddresses.map(clamp),
  ]);

  return detail === "" ? Option.none<string>() : Option.some(detail);
}

export function acpUpdates(agentTitle: string, mcpDispatcher?: string) {
  const pending: string[] = [];
  const emittedTools = new Set<string>();
  const bufferedTools = new Map<string, BufferedTool>();
  const state = { last: "" };

  function flush(): RunEvent[] {
    const text = pending.splice(0).join("").trim();

    if (text === "") return [];
    state.last = text;

    return [{ type: "text", text }];
  }

  function drain() {
    const events: RunEvent[] = [];

    for (const entry of bufferedTools.values())
      if (entry.label !== "" || (entry.dispatcher === undefined && mcpDispatcher !== undefined))
        events.push({
          type: "tool",
          name: entry.label !== "" ? entry.label : agentTitle,
          detail: entry.detail,
        });

    bufferedTools.clear();
    events.push(...flush());

    return { events, reply: state.last };
  }

  function tool(update: Schema.JsonObject, root: string | undefined): ParsedLine {
    const id = textOf(update, "toolCallId");

    if (id !== undefined && emittedTools.has(id)) return NOTHING;
    const buffered = id === undefined ? undefined : bufferedTools.get(id);
    const initial = update["sessionUpdate"] === "tool_call";
    const nameField = textOf(update, "name");
    const structuredName = nameField?.trim() || undefined;
    const prior = initial ? undefined : buffered;

    const dispatcher =
      mcpDispatcher !== undefined &&
      (structuredName === undefined ? prior?.dispatcher : structuredName === mcpDispatcher);

    const raw = nested(update, "rawInput");
    const pendingIdentity = mcpDispatcher !== undefined && dispatcher === undefined;

    const rawName =
      dispatcher === true
        ? mcpDispatcher
        : pendingIdentity
          ? undefined
          : ((dispatcher === false ? nameField : structuredName) ?? textOf(update, "title"));

    const kind = textOf(update, "kind");
    const decodedLocations = Option.getOrUndefined(decodeLocations(update["locations"])) ?? [];
    const path = decodedLocations[0]?.path;
    const location = path === undefined ? undefined : clampDetail(path, root);

    const target =
      dispatcher === false ? undefined : Option.getOrUndefined(mcpTarget(raw, prior?.target));

    const restricted = dispatcher === true || pendingIdentity;
    const safeLocs = restricted ? restrictedLocations(decodedLocations, root) : undefined;

    const ownDetail = restricted
      ? restrictedDetail(raw, safeLocs?.addresses ?? [], root)
      : toolDetail(raw, root);

    let evidence: string | undefined;

    if (restricted) {
      const mergedEvidence = toolLines([
        prior?.detail ?? "",
        Option.getOrUndefined(ownDetail) ?? "",
      ]);

      evidence =
        mergedEvidence !== ""
          ? clamp(mergedEvidence)
          : (prior?.detail ?? (dispatcher === true ? safeLocs?.fallbackPath : undefined));
    } else {
      evidence =
        Option.getOrUndefined(ownDetail) ?? location ?? prior?.ordinaryDetail ?? prior?.detail;
    }

    const detail =
      dispatcher === true && target !== undefined
        ? clamp(toolLines([target, evidence ?? ""]))
        : evidence;

    const status = textOf(update, "status");
    const finished = status === "completed" || status === "failed";

    const priorName = pendingIdentity
      ? undefined
      : buffered?.label === ""
        ? undefined
        : buffered?.label;

    const label = rawName ?? kind;

    const hasPendingSignal =
      buffered !== undefined ||
      textOf(update, "title") !== undefined ||
      kind !== undefined ||
      Object.keys(raw).length > 0 ||
      decodedLocations.length > 0;

    const ready =
      pendingIdentity && finished
        ? hasPendingSignal
        : initial
          ? id === undefined
          : finished && (label ?? priorName) !== undefined;

    const hold =
      (pendingIdentity || (dispatcher === true && target === undefined)) &&
      id !== undefined &&
      !finished;

    if (hold || (detail === undefined && !ready)) {
      if (
        id !== undefined &&
        (initial ||
          label !== undefined ||
          buffered !== undefined ||
          (pendingIdentity && (!finished || hasPendingSignal)))
      )
        bufferedTools.set(id, {
          label: pendingIdentity
            ? ""
            : label === undefined
              ? (buffered?.label ?? "")
              : clamp(shownText(label, root)),
          dispatcher,
          target,
          ordinaryDetail: pendingIdentity
            ? (Option.getOrUndefined(toolDetail(raw, root)) ?? location ?? prior?.ordinaryDetail)
            : undefined,
          detail: restricted ? evidence : (detail ?? buffered?.detail),
        });

      return NOTHING;
    }

    const name = clamp(
      shownText(
        pendingIdentity
          ? agentTitle
          : (rawName ?? (initial ? undefined : priorName) ?? kind ?? agentTitle),
        root,
      ),
    );

    if (id !== undefined) {
      bufferedTools.delete(id);
      emittedTools.add(id);
    }

    const events = initial ? flush() : [];
    events.push({ type: "tool", name, detail });

    return { events };
  }

  function receive(update: Schema.JsonObject, root: string | undefined): ParsedLine {
    switch (update["sessionUpdate"]) {
      case "agent_message_chunk": {
        const content = nested(update, "content");

        if (content["type"] === "text") pending.push(textOf(content, "text") ?? "");

        return NOTHING;
      }

      case "tool_call":
      case "tool_call_update":
        return tool(update, root);
      default:
        return metadata(update);
    }
  }

  return { receive, metadata, drain };
}

function metadata(update: Schema.JsonObject): ParsedLine {
  switch (update["sessionUpdate"]) {
    case "current_mode_update":
      return modeEvent(textOf(update, "currentModeId"));
    case "config_option_update": {
      const result = decodeSetConfigOptionResult(update);

      return Option.isSome(result) ? modeEvent(selectedMode(result.value)) : NOTHING;
    }

    case "plan": {
      const entries = decodePlan(update["entries"]);

      if (Option.isNone(entries)) return NOTHING;
      const completed = entries.value.filter((entry) => entry.status === "completed").length;

      return { events: [{ type: "session", plan: { completed, total: entries.value.length } }] };
    }

    case "usage_update": {
      const usage = decodeUsage(update);

      return Option.isSome(usage) ? { events: [{ type: "session", usage: usage.value }] } : NOTHING;
    }

    case "available_commands_update": {
      const list = decodeCommands(update["availableCommands"]);

      if (Option.isNone(list)) return NOTHING;
      const commands = [...new Set(list.value.map((c) => c.name).filter(safeName))].slice(0, 64);

      return { events: [{ type: "session", commands }] };
    }

    case "session_info_update": {
      const phase = textOf(nested(nested(update, "_meta"), "opencode/compaction"), "status");

      if (phase !== "started" && phase !== "completed" && phase !== "failed") return NOTHING;

      return { events: [{ type: "compaction", state: compaction[phase] }] };
    }

    default:
      return NOTHING;
  }
}
