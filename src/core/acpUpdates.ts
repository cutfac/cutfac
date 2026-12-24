import { Option, Schema } from "effect";

import { selectedMode } from "./acpConfig.ts";
import { decodeLocations, decodeSetConfigOptionResult } from "./acpSchema.ts";
import {
  NOTHING,
  type ParsedLine,
  type RunEvent,
  clamp,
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

const safeName = (name: string) => /^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,63}$/u.test(name);

function modeEvent(mode: string | null | undefined): ParsedLine {
  return mode != null && safeName(mode) ? { events: [{ type: "session", mode }] } : NOTHING;
}

const compaction = { started: "running", completed: "done", failed: "failed" } as const;

export function acpUpdates(agentTitle: string) {
  const pending: string[] = [];
  const emittedTools = new Set<string>();
  const bufferedTools = new Map<string, string>();
  const state = { last: "" };

  function flush(): RunEvent[] {
    const text = pending.splice(0).join("").trim();

    if (text === "") return [];
    state.last = text;

    return [{ type: "text", text }];
  }

  function drain() {
    const events: RunEvent[] = [];

    for (const name of bufferedTools.values()) {
      if (name !== "") events.push({ type: "tool", name });
    }

    bufferedTools.clear();
    events.push(...flush());

    return { events, reply: state.last };
  }

  function tool(update: Schema.JsonObject, root: string | undefined): ParsedLine {
    const id = textOf(update, "toolCallId");

    if (id !== undefined && emittedTools.has(id)) return NOTHING;
    const buffered = id === undefined ? undefined : bufferedTools.get(id);
    const initial = update["sessionUpdate"] === "tool_call";
    const rawName = textOf(update, "name") ?? textOf(update, "title");
    const kind = textOf(update, "kind");
    const path = Option.getOrUndefined(decodeLocations(update["locations"]))?.[0]?.path;

    const detail =
      Option.getOrUndefined(toolDetail(nested(update, "rawInput"), root)) ??
      (path === undefined ? undefined : clamp(shownText(path, root)));

    const status = textOf(update, "status");
    const finished = status === "completed" || status === "failed";
    const priorName = buffered === "" ? undefined : buffered;
    const label = rawName ?? kind;
    const ready = initial ? id === undefined : finished && (label ?? priorName) !== undefined;

    if (detail === undefined && !ready) {
      if (id !== undefined && (initial || label !== undefined))
        bufferedTools.set(id, label === undefined ? "" : clamp(shownText(label, root)));

      return NOTHING;
    }

    const name = clamp(
      shownText(rawName ?? (initial ? undefined : priorName) ?? kind ?? agentTitle, root),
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
