import { Option } from "effect";

import type { Feedback } from "./schema.ts";

interface FeedbackDoc {
  readonly doc: { readonly feedback: ReadonlyArray<Feedback> };
}

/** The request or comment on the item with this board idempotency key, if any. */
export const feedbackForKey = (
  item: FeedbackDoc,
  key: string | undefined,
): Option.Option<Feedback> =>
  Option.fromUndefinedOr(
    key === undefined ? undefined : item.doc.feedback.find((entry) => entry.requestKey === key),
  );

export const followUpForKey = (item: FeedbackDoc, key: string | undefined) =>
  Option.fromUndefinedOr(
    key === undefined
      ? undefined
      : item.doc.feedback.find((entry) =>
          entry.followUps?.some((message) => message.requestKey === key),
        ),
  );

export const storedRequestForKey = (
  item: FeedbackDoc,
  key: string | undefined,
): Option.Option<{ readonly feedback: Feedback; readonly steered: boolean }> => {
  const direct = feedbackForKey(item, key);

  if (Option.isSome(direct)) return Option.some({ feedback: direct.value, steered: false });

  return Option.map(followUpForKey(item, key), (feedback) => ({ feedback, steered: true }));
};

export const feedbackForRequest = (item: FeedbackDoc, key: string | undefined, entry: Feedback) => {
  const { feedback, steered } = Option.getOrElse(storedRequestForKey(item, key), () => ({
    feedback: entry,
    steered: false,
  }));

  return { feedback, duplicate: steered || feedback.id !== entry.id, steered };
};
