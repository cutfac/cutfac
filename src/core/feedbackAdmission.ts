import { Effect, Option, Result } from "effect";

import { type CheckedPointers, checkItemPointers } from "./itemPointers.ts";
import { type Item, getItem } from "./itemRead.ts";
import { storedRequestForKey } from "./requestKey.ts";
import type { Feedback, FeedbackInput } from "./schema.ts";

interface StoredRequest {
  readonly item: Item;
  readonly feedback: Feedback;
  readonly duplicate: true;
  readonly steered: boolean;
}

/** A request's attachments as admitted, or, as the failure, the request already stored. */
export type Admission = Result.Result<CheckedPointers, StoredRequest>;

/** The request already stored with this board key, if any. */
const storedBefore = Effect.fnUntraced(function* (id: string, key: string | undefined) {
  if (key === undefined) return Option.none<StoredRequest>();
  const item = yield* getItem(id);

  return Option.map(storedRequestForKey(item, key), (stored): StoredRequest => ({
    item,
    ...stored,
    duplicate: true,
  }));
});

/**
 * Admit the attachments unless the request is already stored with this key. A refused admission
 * looks for it again, since the same request may have been stored meanwhile.
 */
export const admitAttachments = Effect.fnUntraced(function* (id: string, input: FeedbackInput) {
  const prior = yield* storedBefore(id, input.requestKey);

  if (Option.isSome(prior)) return Result.fail(prior.value);
  const checked = yield* Effect.result(checkItemPointers(id, input.pointers));

  if (Result.isSuccess(checked)) return Result.succeed(checked.success);
  const raced = yield* storedBefore(id, input.requestKey);

  if (Option.isSome(raced)) return Result.fail(raced.value);

  return yield* checked.failure;
});
