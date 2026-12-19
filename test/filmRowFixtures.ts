import { Effect } from "effect";

import { defineVideo, type Composition } from "../src/core/composition.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import type { FilmRowRequest } from "../src/core/filmRowSchema.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { MAIN_ROW } from "../src/core/planningCanvas.ts";
import { readPlanning } from "../src/core/planningStore.ts";
import type { Concept } from "../src/core/storyboard.ts";

export const filmFor = (plan: Concept): Composition =>
  defineVideo({
    version: 1,
    output: "Harbor.mp4",
    width: 640,
    height: 360,
    fps: { num: 30, den: 1 },
    scenes: [
      { id: plan.shots[0]!.id!, frames: 30, background: "#c83232", layers: [] },
      { id: plan.shots[1]!.id!, frames: 15, background: "#3250c8", layers: [] },
    ],
  });

export const openBoard = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "Harbor" });
  const { feedback } = yield* requestEdit(item.id, { body: "Plan", creative: { kind: "board" } });
  const shot = { seconds: 1.5, sketch: "🌊", visual: "Pier", purpose: "Opening", line: "Go" };

  yield* resolveEdit(item.id, feedback.id, "Ready", undefined, {
    concepts: [
      {
        title: "Harbor",
        why: "Quiet",
        shots: [shot, { ...shot, visual: "Boat", line: "Stay" }],
      },
    ],
  });

  const book = yield* readPlanning(item);
  const version = book.versions[0]!;

  if (version.value.kind !== "board") throw new Error("Missing board");

  return { item, parent: feedback.id, base: version.id, plan: version.value.plan };
});

export const plainProduction = Effect.fnUntraced(function* () {
  const board = yield* openBoard();

  const { feedback } = yield* requestEdit(board.item.id, {
    body: "Produce",
    creative: { kind: "produce", parent: board.parent, base: board.base, plan: board.plan },
  });

  return { ...board, item: yield* getItem(board.item.id), production: feedback };
});

export const filmRowRequest = (input: {
  readonly production: string;
  readonly revision: string;
  readonly plan: Concept;
  readonly rowId?: string;
}): FilmRowRequest => ({
  production: input.production,
  revision: input.revision,
  row: { id: input.rowId ?? "row-film", x: 40, y: 880 },
  moves: [{ id: MAIN_ROW, x: 0, y: 440 }],
  title: "Harbor from film",
  why: "See the cuts in the film",
  shots: input.plan.shots.map((shot, index) => ({
    scene: shot.id!,
    frame: index === 0 ? 15 : 40,
    sketch: shot.sketch,
    ...(index === 1 && { drawing: "M 0 0 L 10 10" }),
    visual: shot.visual,
    line: shot.line,
    purpose: shot.purpose,
  })),
});
