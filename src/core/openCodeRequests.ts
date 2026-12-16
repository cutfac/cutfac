import { Option, Schema } from "effect";

import {
  type AgentRequest,
  type ParsedLine,
  UNSUPPORTED,
  mainArgument,
  shownText,
} from "./agentParse.ts";
import { answersGiven, choiceOf, type Question } from "./approval.ts";

type Id = string | number;

const permission = Schema.decodeUnknownOption(
  Schema.Struct({
    toolCall: Schema.Struct({
      title: Schema.String,
      name: Schema.optional(Schema.String),
      kind: Schema.optional(Schema.String),
      rawInput: Schema.optional(Schema.JsonObject),
    }),
    options: Schema.Array(Schema.Struct({ optionId: Schema.String, kind: Schema.String })),
  }),
);

const choices = Schema.Array(
  Schema.Struct({
    const: Schema.String,
    title: Schema.String,
    description: Schema.optional(Schema.String),
  }),
);

const form = Schema.decodeUnknownOption(
  Schema.Struct({
    mode: Schema.Literal("form"),
    message: Schema.String,
    requestedSchema: Schema.Struct({
      properties: Schema.Record(
        Schema.String,
        Schema.Struct({
          title: Schema.optional(Schema.String),
          description: Schema.optional(Schema.String),
          type: Schema.Literals(["string", "array"]),
          oneOf: Schema.optional(choices),
          items: Schema.optional(Schema.Struct({ anyOf: choices })),
        }),
      ),
    }),
  }),
);

const result = (id: Id, value: Schema.JsonObject) =>
  JSON.stringify({ jsonrpc: "2.0", id, result: value }) + "\n";

const ask = (request: AgentRequest): ParsedLine => ({
  events: [],
  control: { kind: "ask", request },
});

const reply = (line: string): ParsedLine => ({
  events: [],
  control: { kind: "reply", lines: [line] },
});

function questions(id: Id, params: Schema.JsonObject, requestID: string): ParsedLine {
  const parsed = form(params);
  const cancel = result(id, { action: "cancel" });

  if (Option.isNone(parsed)) return reply(cancel);

  const {
    message,
    requestedSchema: { properties },
  } = parsed.value;

  const fields = Object.entries(properties)
    .filter(([key]) => !key.endsWith("_custom") || !Object.hasOwn(properties, key.slice(0, -7)))
    .map(([key, field]) => {
      const values = field.oneOf ?? field.items?.anyOf ?? [];

      const question: Question = {
        id: key,
        question: field.title ?? field.description ?? message,
        options: values.map((o) => ({ label: o.title, description: o.description })),
        multiple: field.type === "array",
        other: values.length === 0 || Object.hasOwn(properties, key + "_custom"),
      };

      return { question, values };
    });

  if (fields.length === 0) return reply(cancel);

  return ask({
    approval: {
      id: requestID,
      tool: "question",
      kind: "question",
      always: false,
      rules: [],
      questions: fields.map((f) => f.question),
    },
    answer: (answer) => {
      const given = answersGiven(answer);

      if (given === undefined) return cancel;
      const content: Record<string, string | string[]> = Object.create(null);

      for (const { question: q, values } of fields) {
        const selected = given[q.id] ?? [];
        const matched = values.filter((o) => selected.includes(o.title)).map((o) => o.const);
        const other = selected.find((s) => !values.some((o) => o.title === s));

        if (matched[0] !== undefined) content[q.id] = q.multiple ? matched : matched[0];

        if (q.other && other !== undefined)
          content[values.length === 0 ? q.id : q.id + "_custom"] = other;
      }

      return result(id, { action: "accept", content });
    },
  });
}

export function openCodeRequest(
  id: Id,
  method: string,
  params: Schema.JsonObject,
  root: string | undefined,
  requestID: string,
): ParsedLine {
  if (method === "elicitation/create") return questions(id, params, requestID);

  if (method !== "session/request_permission")
    return reply(
      JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: UNSUPPORTED } }) + "\n",
    );
  const parsed = permission(params);
  const cancel = result(id, { outcome: { outcome: "cancelled" } });

  if (Option.isNone(parsed)) return reply(cancel);
  const { toolCall: call, options } = parsed.value;
  const option = (kind: string) => options.find((o) => o.kind === kind)?.optionId;
  const once = option("allow_once");

  const always =
    call.name === undefined || call.name.startsWith("cutfac_") ? undefined : option("allow_always");

  const deny = option("reject_once");
  const name = call.name ?? call.kind ?? "OpenCode";

  return ask({
    approval: {
      id: requestID,
      tool: name,
      title: shownText(call.title, root),
      kind:
        call.kind === "execute" || name === "shell"
          ? "command"
          : call.kind === "edit"
            ? "edit"
            : "tool",
      detail: Option.getOrUndefined(mainArgument(call.rawInput ?? {}, root)),
      always: always !== undefined,
      rules: [],
    },
    answer: (answer) => {
      const choice = choiceOf(answer);
      const optionId = { allow: once, always, deny }[choice];

      return optionId === undefined
        ? cancel
        : result(id, { outcome: { outcome: "selected", optionId } });
    },
  });
}
