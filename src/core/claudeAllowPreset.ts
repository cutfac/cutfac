import { Effect, Option, Schema } from "effect";

import { COMPILED } from "./build.ts";
import { globalFile, GlobalFileError, serializeConnections } from "./globalFiles.ts";
import { insertJson, readJson } from "./globalJson.ts";

export const ClaudeAllowRule = Schema.Literals(["mcp__cutfac", "mcp__cutfac-dev"]);

export type ClaudeAllowRule = typeof ClaudeAllowRule.Type;

export const ClaudeAllowPreset = Schema.Struct({
  path: Schema.String,
  rule: ClaudeAllowRule,
  enabled: Schema.Boolean,
  collision: Schema.optionalKey(Schema.String),
});

export type ClaudeAllowPreset = typeof ClaudeAllowPreset.Type;

export const claudeAllowRule = (packaged: boolean = COMPILED): ClaudeAllowRule =>
  packaged ? "mcp__cutfac" : "mcp__cutfac-dev";

type JsonFile = Option.Option.Value<ReturnType<typeof readJson>>;

const decodeAllow = Schema.decodeOption(Schema.fromJsonString(Schema.Array(Schema.Json)));

// Only top-level commas separate entries. Preserve even unfamiliar nested values verbatim.
function entries(body: string) {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;

  for (const { 0: token, index } of body.matchAll(/"(?:\\.|[^"\\])*"|[{}[\],]/g)) {
    if (token === "[" || token === "{") depth++;
    else if (token === "]" || token === "}") depth--;
    else if (token === "," && depth === 0) {
      parts.push(body.slice(start, index));
      start = index + 1;
    }
  }

  parts.push(body.slice(start));

  return parts;
}

function editArray(
  file: JsonFile,
  span: { start: number; end: number },
  allow: readonly Schema.Json[],
  rule: ClaudeAllowRule,
  enable: boolean,
) {
  const before = file.text.slice(0, span.start + 1);
  const after = file.text.slice(span.end - 1);
  const body = file.masked.slice(span.start + 1, span.end - 1);
  const value = JSON.stringify(rule);
  const leading = body.slice(0, body.length - body.trimStart().length);
  const trailing = body.slice(body.trimEnd().length);

  if (allow.length === 0) {
    const unit = before.match(/\r?\n([\t ]+)"/)?.[1] ?? "  ";
    const gap = body.includes("\n") ? body + unit : body;

    return before + gap + value + body + after;
  }

  const parts = entries(body.trim());

  if (enable) {
    const last = parts.at(-1) ?? "";
    const separator = last.slice(0, last.length - last.trimStart().length);

    const gap =
      parts.length === 1 || (leading.includes("\n") && !separator.includes("\n"))
        ? leading
        : separator;

    return before + body.trimEnd() + "," + gap + value + trailing + after;
  }

  const kept = parts.filter((_, i) => allow[i] !== rule);

  if (kept.length === 0) return before + after;

  return before + leading + kept.join(",").trim() + trailing + after;
}

type Editor = { collision: string } | { enabled: boolean; edit: (enable: boolean) => string };

function editor(text: Option.Option<string>, rule: ClaudeAllowRule): Editor {
  const permissions = { allow: [rule] };

  if (Option.isNone(text)) {
    return { enabled: false, edit: () => `${JSON.stringify({ permissions }, null, 2)}\n` };
  }

  const parsed = readJson(text.value, false);

  if (Option.isNone(parsed)) return { collision: "Claude settings.json is not valid JSON." };
  const file = parsed.value;
  const member = file.root.members.get("permissions");

  if (member === undefined) {
    return { enabled: false, edit: () => insertJson(file, file.root, "permissions", permissions) };
  }

  const parent = file.objects.get(member.start);

  if (parent === undefined) {
    return { collision: "permissions in Claude settings.json must be a JSON object." };
  }

  const span = parent.members.get("allow");

  if (span === undefined) {
    return { enabled: false, edit: () => insertJson(file, parent, "allow", [rule]) };
  }

  const decoded = decodeAllow(file.json.slice(span.start, span.end));

  if (Option.isNone(decoded)) {
    return { collision: "permissions.allow in Claude settings.json must be an array." };
  }

  return {
    enabled: decoded.value.some((entry) => entry === rule),
    edit: (enable) => editArray(file, span, decoded.value, rule, enable),
  };
}

export const inspectClaudeAllowPreset = Effect.fn("claudeAllowPreset.inspect")(
  function* (options?: { readonly packaged?: boolean }) {
    const { file: path, text } = yield* globalFile("claude-settings");
    const rule = claudeAllowRule(options?.packaged);
    const state = editor(text, rule);

    const preset: ClaudeAllowPreset =
      "collision" in state
        ? { path, rule, enabled: false, collision: state.collision }
        : { path, rule, enabled: state.enabled };

    return preset;
  },
);

export const setClaudeAllowPreset = Effect.fn("claudeAllowPreset.set")(function* (
  enable: boolean,
  options?: { readonly packaged?: boolean },
) {
  return yield* serializeConnections(
    Effect.gen(function* () {
      const { file: path, text, save } = yield* globalFile("claude-settings");
      const rule = claudeAllowRule(options?.packaged);
      const state = editor(text, rule);

      if ("collision" in state) return yield* new GlobalFileError({ message: state.collision });

      if (state.enabled !== enable) {
        const next = state.edit(enable);
        const verified = editor(Option.some(next), rule);

        if ("collision" in verified || verified.enabled !== enable) {
          return yield* new GlobalFileError({ message: "Could not verify Claude settings.json." });
        }

        yield* save(next);
      }

      return { path, rule, enabled: enable };
    }),
  ).pipe(Effect.mapError(({ message }) => new GlobalFileError({ message })));
});
