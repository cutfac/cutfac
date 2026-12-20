import { describe, expect } from "bun:test";

import { Effect } from "effect";

import { evaluateReply } from "../tools/composition-cdp.ts";
import { it } from "./effect.ts";

const failureOf = (json: Parameters<typeof evaluateReply>[0]) =>
  Effect.flip(evaluateReply(json)).pipe(Effect.map((error) => error.message));

describe("Runtime.evaluate replies", () => {
  it.effect("returns a string result", () =>
    Effect.gen(function* () {
      expect(yield* evaluateReply({ result: { type: "string", value: "hello" } })).toBe("hello");
    }),
  );

  it.effect("returns undefined for an undefined result", () =>
    Effect.gen(function* () {
      expect(yield* evaluateReply({ result: { type: "undefined" } })).toBeUndefined();
    }),
  );

  it.effect("surfaces a rejected promise's Error rather than failing to decode it", () =>
    Effect.gen(function* () {
      const message = yield* failureOf({
        result: {
          type: "object",
          subtype: "error",
          className: "Error",
          description: "Error: boom\n at …",
          value: {},
        },
        exceptionDetails: {
          text: "Uncaught (in promise) Error: boom",
          exception: {
            type: "object",
            subtype: "error",
            description: "Error: boom\n    at frame (main.ts:1:1)",
          },
        },
      });

      expect(message).toBe("Page error: Error: boom\n    at frame (main.ts:1:1)");
    }),
  );

  it.effect("falls back to the exception text when the rejection has no description", () =>
    Effect.gen(function* () {
      const message = yield* failureOf({
        result: { type: "object", value: { reason: "no video" } },
        exceptionDetails: {
          text: "Uncaught (in promise)",
          exception: { type: "object", className: "Object" },
        },
      });

      expect(message).toBe("Page error: Uncaught (in promise)");
    }),
  );

  it.effect("names the type and value of a non-string success result", () =>
    Effect.gen(function* () {
      expect(yield* failureOf({ result: { type: "number", value: 42 } })).toBe(
        "Unexpected Runtime.evaluate reply: expected a string, got number 42",
      );

      expect(yield* failureOf({ result: { type: "object", subtype: "null", value: null } })).toBe(
        "Unexpected Runtime.evaluate reply: expected a string, got object/null null",
      );
    }),
  );

  it.effect("reports a reply without an evaluate result", () =>
    Effect.gen(function* () {
      expect(yield* failureOf(undefined)).toContain("Unexpected Runtime.evaluate reply:");
    }),
  );
});
