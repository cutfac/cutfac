import { expect, test } from "bun:test";

import { Option } from "effect";

import type { PlanVersion, Planning } from "../src/core/planning.ts";
import type { Concept, FilmStill, Shot } from "../src/core/storyboard.ts";
import { carryEdits, missingEdits } from "../web/src/lib/row-meta.ts";

const shot = (id: string, line = "", more: Partial<Shot> = {}): Shot => ({
  id,
  seconds: 3,
  sketch: "🌙",
  visual: `${id} visual`,
  line,
  purpose: `${id} purpose`,
  ...more,
});

const plan = (title: string, shots: readonly Shot[]): Concept => ({
  title,
  why: "Why",
  shots: [...shots],
});

const still: FilmStill = {
  src: `history/compositions/assets/${"a".repeat(64)}.png`,
  width: 160,
  height: 90,
  scene: "scene-1",
  revision: "rev-1",
  digest: "b".repeat(64),
  time: 1,
};

interface BoardFields {
  readonly plan: Concept;
  readonly feedbackId?: string;
  readonly index?: number;
  readonly parent?: string;
  readonly manual?: true;
  readonly origin?: PlanVersion["origin"];
}

const board = (id: string, fields: BoardFields): PlanVersion => {
  const { plan: concept, feedbackId, index, parent, manual, origin } = fields;

  return {
    id,
    feedbackId: feedbackId ?? id,
    index: index ?? 0,
    at: "2026-12-18T00:00:00.000Z",
    ...(parent !== undefined && { parent }),
    ...(manual !== undefined && { manual }),
    ...(origin !== undefined && { origin }),
    value: { kind: "board", plan: concept },
  };
};

const bookOf = (versions: readonly PlanVersion[], current: string): Planning => ({
  version: 1,
  created: "2026-12-18T00:00:00.000Z",
  current,
  versions: [...versions],
  drafts: [],
});

const baseShots = [shot("cut-1"), shot("cut-2")];

const first = baseShots[0]!;

const editedLine = "(대사 없음 · 오르골만)";

function usability() {
  const base = board("v7", { plan: plan("달을 빌려 가는 가게", baseShots), feedbackId: "f7" });

  const edit = board("v9", {
    plan: plan("달을 빌려 가는 가게", [first, shot("cut-2", editedLine)]),
    feedbackId: "f7",
    parent: "v7",
    manual: true,
    origin: "edit",
  });

  const filmShots = [shot("cut-1", "", { still }), shot("cut-2", "", { seconds: 5, still })];

  const film = board("v10", {
    plan: plan("영상에서 가져온 콘티", filmShots),
    feedbackId: "f10",
    parent: "v7",
    manual: true,
    origin: "film",
  });

  return {
    book: bookOf([base, edit, film], "v9"),
    filmPlan: film.value.kind === "board" ? film.value.plan : plan("", []),
  };
}

test("a film row from the base lacks the working row's edited cut line", () => {
  const { book, filmPlan } = usability();
  const found = Option.getOrThrow(missingEdits(book, "v9", { version: "v10", plan: filmPlan }));

  expect(found.from.id).toBe("v9");
  expect(found.shots).toEqual(["cut-2"]);
});

test("carrying missing edits keeps the film row's seconds and still", () => {
  const { book, filmPlan } = usability();
  const carried = Option.getOrThrow(carryEdits(book, "v9", { version: "v10", plan: filmPlan }));

  expect(carried.shots[1]?.line).toBe(editedLine);
  expect(carried.shots[1]?.seconds).toBe(5);
  expect(carried.shots[1]?.still).toEqual(still);
  expect(carried.shots[0]).toEqual(filmPlan.shots[0]);
});

test("an alternative that rewrote the same line itself is not missing that edit", () => {
  const { book } = usability();

  const alternative = board("alt", {
    plan: plan("다른 결말", [first, shot("cut-2", "문이 열린다")]),
    feedbackId: "f-alt",
    parent: "v7",
  });

  const withAlt = bookOf([...book.versions, alternative], "v9");

  const alternativePlan =
    alternative.value.kind === "board" ? alternative.value.plan : plan("", []);

  expect(
    Option.getOrUndefined(missingEdits(withAlt, "v9", { version: "alt", plan: alternativePlan })),
  ).toBeUndefined();
});

test("a row descended from the working row reports no missing edits", () => {
  const { book } = usability();
  const childShots = [first, shot("cut-2", editedLine)];

  const child = board("child", {
    plan: plan("달을 빌려 가는 가게", childShots),
    feedbackId: "f7",
    parent: "v9",
    manual: true,
    origin: "copy",
  });

  const withChild = bookOf([...book.versions, child], "v9");

  expect(
    Option.getOrUndefined(
      missingEdits(withChild, "v9", { version: "child", plan: plan("아무거나", childShots) }),
    ),
  ).toBeUndefined();
});
