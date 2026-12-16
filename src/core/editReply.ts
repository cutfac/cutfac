import { Option, Schema } from "effect";

export const suggestionLines = (language: string) => [
  "For creative work, include suggestion in resolve_feedback by default, even when delivering just one line. It fills the empty composer as an editable draft. Keep it out of your reply and never act on it.",
  `Predict the next message this user would type. Write a short request or question in their voice in ${language}, under 80 characters. Refer to a concrete detail in your answer. Skip praise and avoid deciding for them.`,
  "Follow their stated next step first. Otherwise stay at the current stage. For captions or copy, stick to wording, tone, length or the next line. For a scene idea, develop one option or continue the scene by one beat. Keep brainstorming separate from production.",
  "Omit suggestion for a sign-off, confirmation, a request to wait, or a finished edit awaiting review. Skip it if it would repeat work, undo a choice, change a constraint, grant permission or take an external action.",
];

export const suggestedPrompt = Schema.decodeUnknownOption(
  Schema.Trim.check(
    Schema.isMaxLength(120),
    Schema.isPattern(/^(?!\/)[^\p{Cc}\p{Bidi_Control}\u2028\u2029]+$/u),
  ),
);

const FOOTER = /(?:^|\r?\n)```suggestion[ \t]*\r?\n([^\r\n]*)\r?\n```\s*$/u;

/** Older conversations can still end a reply with a draft for the composer. */
export function editReply(text: string) {
  const match = FOOTER.exec(text);

  if (match === null) return { reply: text };

  const reply = text.slice(0, match.index).trimEnd();
  const suggestion = suggestedPrompt(match[1] ?? "");

  return Option.isSome(suggestion) ? { reply, suggestion: suggestion.value } : { reply };
}
