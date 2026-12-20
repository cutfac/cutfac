import { Effect, Schema } from "effect";

import { pointerBatch, PointerEvidence } from "../core/pointerEvidence.ts";
import type { Feedback } from "../core/schema.ts";

export const PointerDetails = Schema.Array(
  Schema.Struct({ messageId: Schema.String, pointers: Schema.Array(PointerEvidence) }),
);

export const pointerDetailsForCall = Effect.gen(function* () {
  const resolve = yield* pointerBatch;

  return Effect.fn("mcp.pointerDetails")(function* (
    ownerId: string,
    entries: ReadonlyArray<Feedback>,
  ) {
    const pointerDetails: Array<(typeof PointerDetails.Type)[number]> = [];

    for (const entry of entries) {
      for (const message of [entry, ...(entry.followUps ?? [])]) {
        if (message.pointers === undefined || message.pointers.length === 0) continue;
        pointerDetails.push({
          messageId: message.id,
          pointers: yield* resolve(ownerId, message.pointers, message.pointerObservations),
        });
      }
    }

    return pointerDetails.length === 0 ? {} : { pointerDetails };
  });
});
