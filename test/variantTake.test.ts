import { expect } from "bun:test";

import { Effect, Option } from "effect";

import { defineVideo } from "../src/core/composition.ts";
import { liveComposition, saveCommand, saveFilm } from "../src/core/compositionStore.ts";
import { requestEdit } from "../src/core/edits.ts";
import { saveVariant } from "../src/core/editVariants.ts";
import { InvalidRequest, StaleRevision } from "../src/core/errors.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const film = (colors: string) =>
  defineVideo({
    version: 1,
    output: "Film.mp4",
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    scenes: Array.from(colors, (color, i) => ({
      id: `shot-${i}`,
      frames: 30,
      background: "#" + color.repeat(6),
      layers: [],
    })),
  });

const speed = { kind: "speed" as const, rate: 2, range: { from: 0, until: 30 } };

it.live("a take saved with the compose revision after a board edit is a conflict", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Stale take" });
    const { id } = item;
    yield* saveFilm(item, film("1234"), undefined);
    const initial = Option.getOrThrow(yield* liveComposition(item));
    const { feedback } = yield* requestEdit(id, { body: "Two takes", variants: 2 });
    const composed = yield* saveCommand(id, speed, initial.revision, "agent");

    const edited = yield* saveCommand(
      id,
      { kind: "delete", range: { from: 60, until: 75 } },
      composed.revision,
      "board",
    );

    const error = yield* Effect.flip(
      saveVariant(id, feedback.id, "faster", undefined, composed.revision),
    );

    expect(error).toBeInstanceOf(StaleRevision);
    expect(error).toMatchObject({ part: "film", current: edited.revision });
    expect(error.message).toBe(
      "The video changed after your compose. Call compose with the item id, make this take again on the latest revision, then save it.",
    );
    const after = yield* getItem(id);
    expect(after.doc.feedback.find((f) => f.id === feedback.id)?.variants?.saved).toEqual([]);
    expect(Option.getOrThrow(yield* liveComposition(after)).revision).toBe(edited.revision);
  }),
);

it.live("saving a live take without its revision is refused", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Missing revision" });
    const { id } = item;
    yield* saveFilm(item, film("123"), undefined);
    const initial = Option.getOrThrow(yield* liveComposition(item));
    const { feedback } = yield* requestEdit(id, { body: "Two takes", variants: 2 });
    yield* saveCommand(id, speed, initial.revision, "agent");

    const error = yield* Effect.flip(saveVariant(id, feedback.id, "faster"));

    expect(error).toBeInstanceOf(InvalidRequest);
    expect(error.message).toBe(
      "Send revision: the composition.revision your last compose returned for this take.",
    );
    const after = yield* getItem(id);
    expect(after.doc.feedback.find((f) => f.id === feedback.id)?.variants?.saved).toEqual([]);
  }),
);

it.live("a live take records the request's base revision", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Base revision" });
    const { id } = item;
    yield* saveFilm(item, film("123"), undefined);
    const initial = Option.getOrThrow(yield* liveComposition(item));
    const { feedback } = yield* requestEdit(id, { body: "Two takes", variants: 2 });
    const composed = yield* saveCommand(id, speed, initial.revision, "agent");

    const { variant } = yield* saveVariant(id, feedback.id, "faster", undefined, composed.revision);

    const requested = (yield* getItem(id)).doc.feedback.find((f) => f.id === feedback.id);
    expect(variant.revision).toBe(composed.revision);
    expect(variant.base).toBeString();
    expect(variant.base).toBe(requested?.context?.beforeRevision);
    expect(variant.base).toBe(initial.revision);
  }),
);
