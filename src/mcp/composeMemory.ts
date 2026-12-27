import { Context, Effect, HashMap, Layer, Option, Ref } from "effect";

export interface ComposeMemoryService {
  readonly remember: (item: string, revision: string) => Effect.Effect<void>;
  readonly last: (item: string) => Effect.Effect<Option.Option<string>>;
  readonly clear: Effect.Effect<void>;
}

/** The composition revision this MCP process last returned from compose, by item id. */
export class ComposeMemory extends Context.Service<ComposeMemory, ComposeMemoryService>()(
  "cutfac/ComposeMemory",
) {
  static readonly layer = Layer.effect(
    ComposeMemory,
    Effect.gen(function* () {
      const revisions = yield* Ref.make(HashMap.empty<string, string>());

      return ComposeMemory.of({
        remember: (item, revision) => Ref.update(revisions, HashMap.set(item, revision)),
        last: (item) =>
          Ref.get(revisions).pipe(Effect.map((remembered) => HashMap.get(remembered, item))),
        clear: Ref.set(revisions, HashMap.empty()),
      });
    }),
  );
}
