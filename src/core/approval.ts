import { Effect, Option, Schema } from "effect";

/**
 * What a request is for, so the board can say it plainly: running a command, reaching the
 * internet, changing files, more access than its sandbox gives, any other tool, or questions
 * the agent asks the user with its own tool for asking.
 */
export const ApprovalKind = Schema.Literals([
  "command",
  "network",
  "edit",
  "access",
  "mcp",
  "tool",
  "question",
]);

export type ApprovalKind = typeof ApprovalKind.Type;

export const ApprovalNotice = Schema.Literals([
  "mcp-empty-args",
  "mcp-supplied-args",
  "mcp-unverified",
  "mcp-conflicting",
  "mcp-command",
  "mcp-address",
  "mcp-unrecognized",
]);

export type ApprovalNotice = typeof ApprovalNotice.Type;

/** An answer the agent offers to a question, with its note on what it means. */
export const QuestionOption = Schema.Struct({
  label: Schema.String,
  description: Schema.optional(Schema.String),
});

/** One question the agent asks the user, with the answers it offers. */
export const Question = Schema.Struct({
  /** The agent's own id for the question, which its answer goes back under. */
  id: Schema.String,
  /** A word or two for what it is about, when the agent gives one. */
  header: Schema.optional(Schema.String),
  question: Schema.String,
  options: Schema.Array(QuestionOption),
  /** Whether the user may pick more than one of the options. */
  multiple: Schema.Boolean,
  /** Whether the user may write an answer of their own instead. */
  other: Schema.Boolean,
  /** Whether what the user writes is a secret, so the board hides it as they type. */
  secret: Schema.optional(Schema.Boolean),
  required: Schema.optional(Schema.Boolean),
  customRequired: Schema.optional(Schema.Boolean),
  numeric: Schema.optional(Schema.Literals(["integer", "number"])),
  minimum: Schema.optional(Schema.Finite),
  maximum: Schema.optional(Schema.Finite),
  minLength: Schema.optional(Schema.Int),
  maxLength: Schema.optional(Schema.Int),
  minItems: Schema.optional(Schema.Int),
  maxItems: Schema.optional(Schema.Int),
});

export type Question = typeof Question.Type;

/**
 * A request the agent makes during a run: to use a tool its settings don't let it use unasked,
 * or, of the `question` kind, for the user's answers to its questions.
 */
export const Approval = Schema.Struct({
  /** The agent's own id for the request, which the answer goes back with. */
  id: Schema.String,
  /** The tool it wants to use, as the agent names it. */
  tool: Schema.String,
  /** What the request is for; a tool when the agent doesn't say. */
  kind: Schema.optional(ApprovalKind),
  /** Whether allowing it lets the agent reach the internet. */
  network: Schema.optional(Schema.Boolean),
  /** The agent's sentence for what it wants to do, when it gives one. */
  title: Schema.optional(Schema.String),
  /** The argument that matters: the command, file, or address. */
  detail: Schema.optional(Schema.String),
  notices: Schema.optional(Schema.Array(ApprovalNotice)),
  /** The agent's note on it: what it is for, or why it asks, when it gives one. */
  reason: Schema.optional(Schema.String),
  /** Whether the agent offers to stop asking for this, so Always allow means something. */
  always: Schema.Boolean,
  /** ACP explicitly lists the available permission choices. */
  once: Schema.optional(Schema.Boolean),
  /** Review form answers before submitting, with separate decline and cancel actions. */
  review: Schema.optional(Schema.Boolean),
  /** The allow rules Always allow keeps in the agent's settings, such as `Bash(ffmpeg:*)`. */
  rules: Schema.Array(Schema.String),
  /** Whether Always allow lasts only for this conversation, rather than kept in the agent's settings. */
  session: Schema.optional(Schema.Boolean),
  /** What the agent asks, for a request of the `question` kind. */
  questions: Schema.optional(Schema.Array(Question)),
});

export type Approval = typeof Approval.Type;

/** The user's answer: this once, from now on as the agent offered, or not at all. */
export const ApprovalAnswer = Schema.Literals(["allow", "always", "deny"]);

export type ApprovalAnswer = typeof ApprovalAnswer.Type;

/** The user's answers to the agent's questions: what they picked or wrote, by question id. */
export const QuestionAnswers = Schema.Struct({
  answers: Schema.Record(Schema.String, Schema.Array(Schema.String)),
});

export type QuestionAnswers = typeof QuestionAnswers.Type;

/** The answer to any request: a choice on a tool, or answers to questions, which deny passes on. */
export const Answer = Schema.Union([ApprovalAnswer, QuestionAnswers, Schema.Literal("cancel")]);

export type Answer = typeof Answer.Type;

const isQuestionAnswers = Schema.is(QuestionAnswers);

const decodeNumber = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Finite));

const within = (value: number, min?: number, max?: number) =>
  (min === undefined || value >= min) && (max === undefined || value <= max);

export function validSelection(q: Question, selected: readonly string[]) {
  if (selected.length === 0) return q.required === false && q.customRequired !== true;

  if ((!q.multiple && selected.length > 1) || new Set(selected).size !== selected.length)
    return false;

  const written = selected.filter((label) => !q.options.some((o) => o.label === label));
  const picked = selected.length - written.length;

  if (picked > 0 && !within(picked, q.minItems, q.maxItems)) return false;

  if (q.required === true && q.options.length > 0 && picked === 0) return false;

  if (written.length === 0) return q.customRequired !== true;
  const value = written[0];

  if (!q.other || written.length > 1 || value === undefined || value.trim() === "") return false;

  if (q.numeric === undefined) return within([...value].length, q.minLength, q.maxLength);
  const number = decodeNumber(value);

  return (
    Option.isSome(number) &&
    within(number.value, q.minimum, q.maximum) &&
    (q.numeric !== "integer" || Number.isSafeInteger(number.value))
  );
}

function validReview(approval: Approval, given: QuestionAnswers["answers"]) {
  const questions = approval.questions ?? [];

  return (
    questions.length > 0 &&
    Object.keys(given).every((key) => questions.some((q) => q.id === key)) &&
    questions.every((q) => validSelection(q, given[q.id] ?? []))
  );
}

/** Whether `answer` can answer `approval`: answers only questions, and a choice only the rest. */
export const answers = (approval: Approval, answer: Answer) =>
  approval.kind === "question"
    ? answer === "deny" ||
      (approval.review === true && answer === "cancel") ||
      (isQuestionAnswers(answer) &&
        (approval.review !== true || validReview(approval, answer.answers)))
    : answer === "deny" ||
      (answer === "allow" && approval.once !== false) ||
      (answer === "always" && (approval.once === undefined || approval.always));

/** The choice `answer` makes on a tool, which answers to questions never are. */
export const choiceOf = (answer: Answer): ApprovalAnswer =>
  answer === "cancel" || isQuestionAnswers(answer) ? "deny" : answer;

/** What the user picked or wrote for each question, by its id; none when they skipped them. */
export const answersGiven = (answer: Answer) =>
  isQuestionAnswers(answer) ? answer.answers : undefined;

/** Only answers to public questions the agent actually asked belong in the chat. */
export function publicReplies(approval: Approval, answer: Answer) {
  const given = answersGiven(answer);

  if (approval.kind !== "question" || approval.review === true || given === undefined) return [];

  const questions = approval.questions ?? [];
  const privateIds = new Set(questions.filter((question) => question.secret).map((q) => q.id));

  return questions.flatMap(({ id, question }) => {
    if (privateIds.has(id) || !Object.hasOwn(given, id)) return [];

    const body = given[id]?.join(", ").trim() ?? "";

    return body === "" ? [] : [{ question, body }];
  });
}

/** Put a request to whoever watches the run, and wait for their answer. */
export type Ask = (approval: Approval) => Effect.Effect<Answer>;

/** Turns every request down, for a run no one is there to answer. */
export const refuse: Ask = () => Effect.succeed("deny");
