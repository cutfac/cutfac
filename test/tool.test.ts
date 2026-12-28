import { describe, expect } from "bun:test";

import { Effect, Schema, Stream } from "effect";
import { Toolkit } from "effect/ai";

import { tool } from "../src/mcp/tool.ts";
import { testEffect } from "./effect.ts";

const PlainClip = tool("plain_clip", {
  description: "Returns clips without declaring a result schema.",
  parameters: Schema.Struct({}),
  readonly: true,
});

const PlainClips = Toolkit.make(PlainClip);

const it = testEffect(
  PlainClips.toLayer({
    plain_clip: () =>
      Effect.succeed({
        clips: [
          { id: "a", format: "demo" },
          { id: "b", format: undefined },
        ],
        note: undefined,
        meta: { keep: "yes", hidden: undefined, nested: { inner: undefined, value: 1 } },
      }),
  }),
);

describe("a tool's result", () => {
  it.effect("strips nested undefined fields and has no object output schema", () =>
    Effect.gen(function* () {
      const tools = yield* PlainClips;

      const result = yield* tools
        .handle("plain_clip", {})
        .pipe(Effect.flatMap(Stream.runLast), Effect.flatMap(Effect.fromOption));

      expect(result.encodedResult).toStrictEqual({
        clips: [{ id: "a", format: "demo" }, { id: "b" }],
        meta: { keep: "yes", nested: { value: 1 } },
      });
      expect(Schema.toJsonSchemaDocument(PlainClip.successSchema).schema).toStrictEqual({});
    }),
  );
});
