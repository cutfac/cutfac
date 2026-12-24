import { Option, Schema } from "effect";

import { acpResult, type AcpId } from "./acpSchema.ts";
import type { AgentRequest } from "./agentParse.ts";
import { answersGiven, type Question, type QuestionAnswers } from "./approval.ts";

const text = Schema.String.check(Schema.isPattern(/\S/));

const optional = <S extends Schema.Constraint>(s: S) => Schema.optional(Schema.NullOr(s));

const labels = { title: optional(Schema.String), description: optional(Schema.String) };

const namedChoices = Schema.NonEmptyArray(Schema.Struct({ const: text, ...labels }));

const enumeration = {
  enum: Schema.optional(Schema.NonEmptyArray(text)),
  enumNames: Schema.optional(Schema.NonEmptyArray(text)),
};

const count = optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)));

const Field = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("string"),
    ...labels,
    ...enumeration,
    oneOf: optional(namedChoices),
    minLength: count,
    maxLength: count,
    default: optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("array"),
    ...labels,
    items: Schema.Struct({
      type: Schema.optional(Schema.Literal("string")),
      ...enumeration,
      anyOf: optional(namedChoices),
    }),
    minItems: count,
    maxItems: count,
    default: optional(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    type: Schema.Literals(["integer", "number"]),
    ...labels,
    minimum: optional(Schema.Finite),
    maximum: optional(Schema.Finite),
    default: optional(Schema.Finite),
  }),
  Schema.Struct({ type: Schema.Literal("boolean"), ...labels, default: optional(Schema.Boolean) }),
]);

type Field = typeof Field.Type;

type TextField = Extract<Field, { type: "string" }>;

const decodeForm = Schema.decodeUnknownOption(
  Schema.Struct({
    mode: Schema.Literal("form"),
    message: text,
    requestedSchema: Schema.JsonObject,
  }),
);

const decodeFields = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.optional(Schema.Literal("object")),
    $schema: Schema.optional(Schema.String),
    properties: Schema.Record(text, Field),
    required: optional(Schema.Array(text)),
    additionalProperties: Schema.optional(Schema.Literal(false)),
  }),
  { onExcessProperty: "error" },
);

const credential = [
  /pass(?:word|phrase|code|wd)|secret|token|credential|(?:api|private|access|auth|signing|recovery)key/i,
  /(?:recovery|backup|seed|mnemonic)(?:code|phrase|words?)|mnemonic|authorization|authheader|bearer|sessioncookie/i,
  /(?:onetime|verification|security|auth|authentication|login|signin|transaction|confirmation|2fa|mfa)(?:code|pin)|totp/i,
  /(?:credit|debit|payment)card|card(?:number|expiry|expiration)|bankaccount|routingnumber|transactionpassword/i,
  /비밀번호|패스워드|패스코드|암호|(?:인증|로그인|일회용|1회용|원타임)(?:번호|코드|핀)|오티피/i,
  /복구코드|복구문구|시드구문|토큰|(?:api|에이피아이|비밀|개인|인증|접근|액세스)키|카드번호|보안코드/i,
];

const sensitive = (...parts: (string | undefined | null)[]) =>
  parts.some((part) => {
    if (part == null) return false;

    const words = part
      .normalize("NFKC")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[_-]/g, " ");

    if (/\b(?:otp|pin|cvv2?|cvc2?|2fa|mfa)\b/i.test(words)) return true;
    const compact = words.replace(/[\s\p{P}\p{Cf}]/gu, "");

    return credential.some((pattern) => pattern.test(compact));
  });

interface Choice {
  readonly label: string;
  readonly value: string;
  readonly description?: string | undefined;
}

function options(field: Field): Option.Option<readonly Choice[]> {
  if (field.type === "boolean")
    return Option.some(["true", "false"].map((value) => ({ label: value, value })));

  if (field.type !== "array" && field.type !== "string") return Option.some([]);

  const named = field.type === "array" ? field.items.anyOf : field.oneOf;
  const { enum: values, enumNames } = field.type === "array" ? field.items : field;

  if (named != null && values != null) return Option.none();

  if (enumNames != null && enumNames.length !== values?.length) return Option.none();

  const list =
    named?.map((o) => ({
      label: o.title ?? o.const,
      value: o.const,
      description: o.description ?? undefined,
    })) ??
    values?.map((value, index) => ({ label: enumNames?.[index] ?? value, value })) ??
    [];

  if (field.type === "array" && list.length === 0) return Option.none();

  if (list.some((o: Choice) => o.label.trim() === "" || sensitive(o.label, o.value, o.description)))
    return Option.none();

  if (
    new Set(list.map((o) => o.label)).size !== list.length ||
    new Set(list.map((o) => o.value)).size !== list.length
  )
    return Option.none();

  return Option.some(list);
}

interface Input {
  readonly question: Question;
  readonly field: Field;
  readonly choices: readonly Choice[];
  readonly custom: TextField | undefined;
}

const within = (n: number, min?: number | null, max?: number | null) =>
  (min == null || n >= min) && (max == null || n <= max);

function possible(field: Field) {
  switch (field.type) {
    case "string":
      return within(Math.max(1, field.minLength ?? 0), null, field.maxLength);
    case "array":
      return within(Math.max(1, field.minItems ?? 0), null, field.maxItems);
    case "integer":
    case "number":
      return field.minimum == null || field.maximum == null || field.minimum <= field.maximum;
    case "boolean":
      return true;
  }
}

const validText = (value: string, field: TextField) =>
  value.trim() !== "" && within([...value].length, field.minLength, field.maxLength);

const decodeNumber = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Finite));

function contentOf(
  inputs: readonly Input[],
  given: QuestionAnswers["answers"],
  required: readonly string[],
) {
  const content: Record<string, Schema.Json> = Object.create(null);

  if (Object.keys(given).some((key) => !inputs.some((input) => input.question.id === key)))
    return Option.none();

  for (const { question, field, choices, custom } of inputs) {
    const key = question.id;
    const selected = given[key] ?? [];

    if (selected.length === 0) continue;

    if ((!question.multiple && selected.length > 1) || new Set(selected).size !== selected.length)
      return Option.none();

    const matched: string[] = [];

    for (const label of selected) {
      const option = choices.find((o) => o.label === label);

      if (option !== undefined) {
        matched.push(option.value);
      } else if (custom !== undefined) {
        const other = key + "_custom";

        if (Object.hasOwn(content, other) || !validText(label, custom)) return Option.none();
        content[other] = label;
      } else if (choices.length === 0) {
        matched.push(label);
      } else return Option.none();
    }

    const first = matched[0];

    if (first === undefined) continue;

    switch (field.type) {
      case "array":
        if (!within(matched.length, field.minItems, field.maxItems)) return Option.none();
        content[key] = matched;
        break;
      case "boolean":
        content[key] = first === "true";
        break;
      case "integer":
      case "number": {
        const n = decodeNumber(first);

        if (
          Option.isNone(n) ||
          !within(n.value, field.minimum, field.maximum) ||
          (field.type === "integer" && !Number.isSafeInteger(n.value))
        )
          return Option.none();
        content[key] = n.value;
        break;
      }

      case "string":
        if (!validText(first, field)) return Option.none();
        content[key] = first;
        break;
    }
  }

  if (required.some((key) => !Object.hasOwn(content, key))) return Option.none();

  return Option.some(content);
}

export function acpForm(
  id: AcpId,
  params: Schema.JsonObject,
  requestID: string,
  cancel: string,
): Option.Option<AgentRequest> {
  const form = decodeForm(params);

  if (Option.isNone(form) || sensitive(form.value.message)) return Option.none();
  const schema = decodeFields(form.value.requestedSchema);

  if (Option.isNone(schema)) return Option.none();
  const { properties } = schema.value;
  const required = schema.value.required ?? [];

  if (
    new Set(required).size !== required.length ||
    required.some((key) => !Object.hasOwn(properties, key))
  )
    return Option.none();
  const inputs: Input[] = [];

  for (const [key, field] of Object.entries(properties)) {
    if (
      !possible(field) ||
      Object.hasOwn(Object.prototype, key) ||
      sensitive(key, field.title, field.description)
    )
      return Option.none();

    if (key.endsWith("_custom") && Object.hasOwn(properties, key.slice(0, -7))) continue;
    const choices = options(field);

    if (
      Option.isNone(choices) ||
      (field.type === "array" && (field.minItems ?? 0) > choices.value.length) ||
      (field.type === "string" && choices.value.some((o) => !validText(o.value, field)))
    )
      return Option.none();
    const custom = properties[key + "_custom"];

    if (
      custom !== undefined &&
      (custom.type !== "string" ||
        custom.oneOf != null ||
        custom.enum != null ||
        custom.enumNames != null ||
        choices.value.length === 0 ||
        (field.type !== "string" && field.type !== "array") ||
        properties[key + "_custom_custom"] !== undefined)
    )
      return Option.none();
    const title = field.title?.trim() || field.description?.trim() || key;

    const written =
      custom ?? (field.type === "string" && choices.value.length === 0 ? field : undefined);

    const numeric = field.type === "integer" || field.type === "number" ? field : undefined;
    inputs.push({
      field,
      choices: choices.value,
      custom,
      question: {
        id: key,
        required: required.includes(key),
        customRequired: custom === undefined ? undefined : required.includes(key + "_custom"),
        numeric: numeric?.type,
        minimum: numeric?.minimum ?? undefined,
        maximum: numeric?.maximum ?? undefined,
        minLength: written?.minLength ?? undefined,
        maxLength: written?.maxLength ?? undefined,
        minItems: field.type === "array" ? (field.minItems ?? undefined) : undefined,
        maxItems: field.type === "array" ? (field.maxItems ?? undefined) : undefined,
        question:
          field.title != null && field.description != null
            ? `${title}\n${field.description}`
            : title,
        options: choices.value.map(({ label, description }) => ({ label, description })),
        multiple: field.type === "array",
        other: choices.value.length === 0 || custom !== undefined,
      },
    });
  }

  if (inputs.length === 0) return Option.none();

  return Option.some({
    approval: {
      id: requestID,
      tool: "question",
      kind: "question",
      review: true,
      title: form.value.message,
      always: false,
      rules: [],
      questions: inputs.map((input) => input.question),
    },
    answer: (answer) => {
      if (answer === "deny") return acpResult(id, { action: "decline" });
      const given = answersGiven(answer);

      if (given === undefined) return cancel;
      const content = contentOf(inputs, given, required);

      return Option.isNone(content)
        ? cancel
        : acpResult(id, { action: "accept", content: content.value });
    },
  });
}
