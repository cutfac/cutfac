import { expect, test } from "bun:test";

import { Effect, Option } from "effect";

import { defineVideo } from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { liveComposition, saveFilm, saveCommand } from "../src/core/compositionStore.ts";
import { requestEdit, resolveEdit, restoreBefore } from "../src/core/edits.ts";
import { saveVariant } from "../src/core/editVariants.ts";
import { undo, redo } from "../src/core/history.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const video: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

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

video(
  "a restore clears the review ranges while the film stays unpublished",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Restore" });
      const { id } = item;
      const read = Effect.map(liveComposition(item), Option.getOrThrow);
      yield* saveFilm(item, film("123"), undefined);
      const before = yield* read;

      const { feedback } = yield* requestEdit(id, { body: "Lighten the last shot" });
      yield* saveFilm(yield* getItem(id), film("120"), before.revision);
      yield* resolveEdit(id, feedback.id, "Done");

      const edited = yield* read;
      expect(edited.changes).toEqual([{ from: 60, until: 90 }]);
      expect(edited.published).toBeFalse();

      const plan = yield* exportPlan(item, edited.revision);
      yield* exportComposition(item, { ...plan, record: true }, () => Effect.void);
      expect((yield* read).published).toBeTrue();

      yield* restoreBefore(id, feedback.id);

      const restored = yield* read;
      expect(restored.revision).toBe(before.revision);
      expect(restored.published).toBeFalse();
      expect(restored.sinceExport).toEqual([{ from: 60, until: 90 }]);
      expect(restored.changes).toEqual([]);
    }),
  20000,
);

it.live("a restore clears the review ranges written while comparing pending variants", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Variant restore" });
    const { id } = item;
    const read = Effect.map(liveComposition(item), Option.getOrThrow);
    yield* saveFilm(item, film("000"), undefined);
    const { feedback } = yield* requestEdit(id, { body: "Colour choices", variants: 2 });

    for (const colors of ["100", "120"]) {
      yield* saveFilm(yield* getItem(id), film(colors), (yield* read).revision);
      yield* saveVariant(id, feedback.id, colors, undefined, (yield* read).revision);
    }

    yield* resolveEdit(id, feedback.id, "Choose");
    const reviewed = yield* read;
    expect(reviewed.published).toBeFalse();
    expect(reviewed.changes.length).toBeGreaterThan(0);

    yield* restoreBefore(id, feedback.id);

    const restored = yield* read;
    expect(restored.published).toBeFalse();
    expect(restored.changes).toEqual([]);
  }),
);

it.live("rejecting a delayed agent edit preserves a cut made after the request", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Delayed changes" });
    const { id } = item;
    const read = Effect.map(liveComposition(item), Option.getOrThrow);
    yield* saveFilm(item, film("123"), undefined);
    const initial = yield* read;

    const { feedback } = yield* requestEdit(id, {
      body: "Cut the last half second",
      timecode: 2.5,
      end: 3,
    });

    const manual = yield* saveCommand(
      id,
      { kind: "speed", rate: 2, range: { from: 0, until: 30 } },
      initial.revision,
      "board",
    );

    const saved = yield* saveCommand(
      id,
      { feedbackId: feedback.id, kind: "delete", range: { from: 60, until: 75 } },
      manual.revision,
      "agent",
    );

    expect((yield* read).changes).toEqual([{ from: 59, until: 60 }]);
    yield* resolveEdit(id, feedback.id, "Done");
    const review = (yield* getItem(id)).doc.feedback[0]!;
    expect(review.context?.beforeRevision).toBe(manual.revision);
    expect(review.context?.afterRevision).toBe(saved.revision);
    yield* restoreBefore(id, feedback.id);
    expect((yield* read).revision).toBe(manual.revision);
  }),
);

it.live("a late agent reply cannot claim or overwrite a newer manual edit", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Newer edits" });
    const { id } = item;
    const read = Effect.map(liveComposition(item), Option.getOrThrow);
    yield* saveFilm(item, film("123"), undefined);

    const { feedback } = yield* requestEdit(id, {
      body: "Make the ending shorter",
      timecode: 2,
      end: 3,
    });

    const changed = yield* saveCommand(
      id,
      { kind: "speed", rate: 2, range: { from: 60, until: 90 }, feedbackId: feedback.id },
      (yield* read).revision,
      "agent",
    );

    const later = yield* saveCommand(
      id,
      { kind: "delete", range: { from: 0, until: 10 } },
      changed.revision,
      "board",
    );

    yield* resolveEdit(id, feedback.id, "Done");
    const context = (yield* getItem(id)).doc.feedback[0]?.context;
    expect(context?.afterRevision).toBe(changed.revision);
    expect((yield* Effect.flip(restoreBefore(id, feedback.id)))._tag).toBe("Conflict");
    expect((yield* read).revision).toBe(later.revision);
  }),
);
