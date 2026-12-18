import { expect } from "bun:test";

import { Effect, Option } from "effect";

import { defineVideo } from "../src/core/composition.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { undo, redo } from "../src/core/history.ts";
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

it.live("review follows one request across saves, then starts fresh on the next edit", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Review" });
    const read = Effect.map(liveComposition(item), Option.getOrThrow);

    const save = Effect.fnUntraced(function* (colors: string) {
      yield* saveFilm(yield* getItem(item.id), film(colors), (yield* read).revision);
    });

    yield* saveFilm(item, film("000"), undefined);
    yield* save("100");
    const { feedback } = yield* requestEdit(item.id, { body: "Lighten the last two shots" });
    yield* save("120");
    yield* save("123");
    yield* resolveEdit(item.id, feedback.id, "Done");
    expect((yield* read).changes).toEqual([
      { from: 30, until: 60 },
      { from: 60, until: 90 },
    ]);
    yield* save("133");
    expect((yield* read).changes).toEqual([{ from: 30, until: 60 }]);
    yield* undo(item.id);
    expect((yield* read).changes).toEqual([{ from: 30, until: 60 }]);
    yield* redo(item.id);
    expect((yield* read).changes).toEqual([{ from: 30, until: 60 }]);
  }),
);
