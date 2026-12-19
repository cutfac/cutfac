import { expect, test } from "bun:test";

import { Option } from "effect";

import type { PlanVersion, Planning } from "../src/core/planning.ts";
import type { Concept, FilmStill, Shot } from "../src/core/storyboard.ts";
import {
  carryEdits,
  missingEdits,
  rowOrigin,
  rowTitle,
  workingRow,
} from "../web/src/lib/row-meta.ts";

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

const outline = (id: string, parent: string): PlanVersion => ({
  id,
  feedbackId: id,
  index: 0,
  at: "2026-12-18T00:00:00.000Z",
  parent,
  value: {
    kind: "outline",
    outline: { title: "달", hook: "h", cast: "c", story: "s", look: "l", script: "sc" },
  },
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

test("the working row follows the current version's nearest board ancestor", () => {
  const base = board("v11", { plan: plan("달을 빌려 가는 가게", baseShots), feedbackId: "f11" });

  const ideas: PlanVersion = {
    id: "v12",
    feedbackId: "v12",
    index: 0,
    at: "2026-12-18T00:00:00.000Z",
    parent: "v11",
    value: {
      kind: "ideas",
      ideas: [{ title: "다른 첫 장면", hook: "h", premise: "p", why: "w", seconds: 10 }],
    },
  };

  const book = bookOf([base, ideas], "v12");

  expect(workingRow(book)).toBe("v11");
  expect(workingRow(bookOf([base], "v11"))).toBe("v11");
  expect(workingRow(bookOf([ideas], "v12"))).toBeUndefined();
});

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

test("a pending draft on the working row counts as missing edits for another row", () => {
  const base = board("v7", { plan: plan("달을 빌려 가는 가게", baseShots), feedbackId: "f7" });

  const working = board("v9", {
    plan: plan("달을 빌려 가는 가게", baseShots),
    feedbackId: "f7",
    parent: "v7",
    manual: true,
    origin: "edit",
  });

  const film = board("v10", {
    plan: plan("영상에서 가져온 콘티", baseShots),
    feedbackId: "f10",
    parent: "v7",
    manual: true,
    origin: "film",
  });

  const filmPlan = plan("영상에서 가져온 콘티", baseShots);

  const book: Planning = {
    ...bookOf([base, working, film], "v9"),
    drafts: [
      {
        base: "v9",
        token: "draft-v9",
        value: {
          kind: "board",
          plan: plan("달을 빌려 가는 가게", [first, shot("cut-2", "초안 대사")]),
        },
      },
    ],
  };

  const found = Option.getOrThrow(missingEdits(book, "v9", { version: "v10", plan: filmPlan }));

  expect(found.from.id).toBe("v9");
  expect(found.shots).toEqual(["cut-2"]);
  expect(found.count).toBe(1);
});

test("the common ancestor is the nearest shared board version, skipping an outline", () => {
  const root = board("v5", { plan: plan("달을 빌려 가는 가게", baseShots), feedbackId: "f5" });
  const middle = outline("v6", "v5");

  const left = board("v7", {
    plan: plan("달을 빌려 가는 가게", baseShots),
    feedbackId: "f-left",
    parent: "v6",
  });

  const right = board("v8", {
    plan: plan("달을 빌려 가는 가게", baseShots),
    feedbackId: "f-right",
    parent: "v6",
  });

  const working = board("v9", {
    plan: plan("달을 빌려 가는 가게", [first, shot("cut-2", editedLine)]),
    feedbackId: "f-left",
    parent: "v7",
    manual: true,
    origin: "edit",
  });

  const row = board("v10", {
    plan: plan("달을 빌려 가는 가게", baseShots),
    feedbackId: "f-right",
    parent: "v8",
    manual: true,
    origin: "copy",
  });

  const book = bookOf([root, middle, left, right, working, row], "v9");
  const rowPlan = plan("달을 빌려 가는 가게", baseShots);

  const found = Option.getOrThrow(missingEdits(book, "v9", { version: "v10", plan: rowPlan }));

  expect(found.shots).toEqual(["cut-2"]);
  expect(found.count).toBe(1);
});

const labels = { copy: "사본", option: (letter: string) => `안 ${letter}` };

test("a duplicated row title says copy only while it keeps its parent's title", () => {
  const parent = board("v7", { plan: plan("달을 빌려 가는 가게", baseShots) });

  const copy = board("copy", {
    plan: plan("달을 빌려 가는 가게", baseShots),
    parent: "v7",
    manual: true,
    origin: "duplicate",
  });

  const renamed = board("renamed", {
    plan: plan("다른 제목", baseShots),
    parent: "v7",
    manual: true,
    origin: "duplicate",
  });

  const book = bookOf([parent, copy, renamed], "v7");

  expect(rowTitle(copy, book, labels)).toBe("달을 빌려 가는 가게 · 사본");
  expect(rowTitle(renamed, book, labels)).toBe("다른 제목");
});

test("an AI alternative names its option letter when it keeps the parent's title", () => {
  const parent = board("v7", { plan: plan("달을 빌려 가는 가게", baseShots) });

  const option = (id: string, index: number, title: string) =>
    board(id, {
      plan: plan(title, baseShots),
      feedbackId: "f-alt",
      index,
      parent: "v7",
    });

  const optionA = option("alt-0", 0, "달을 빌려 가는 가게");

  const optionB = option("alt-1", 1, "달을 빌려 가는 가게");

  const own = option("alt-2", 2, "빈 간판");
  const book = bookOf([parent, optionA, optionB, own], "v7");

  expect(rowTitle(optionA, book, labels)).toBe("달을 빌려 가는 가게 · 안 A");
  expect(rowTitle(optionB, book, labels)).toBe("달을 빌려 가는 가게 · 안 B");
  expect(rowTitle(own, book, labels)).toBe("빈 간판");
});

test("a film row keeps its stored title", () => {
  const parent = board("v7", { plan: plan("달을 빌려 가는 가게", baseShots) });

  const film = board("v10", {
    plan: plan("달을 빌려 가는 가게", baseShots),
    parent: "v7",
    manual: true,
    origin: "film",
  });

  expect(rowTitle(film, bookOf([parent, film], "v7"), labels)).toBe("달을 빌려 가는 가게");
});

test("row origins tell film, duplicates, manual edits and AI options apart", () => {
  const parent = board("v7", { plan: plan("달을 빌려 가는 가게", baseShots), feedbackId: "f7" });

  const film = board("film", {
    plan: plan("영상", baseShots),
    parent: "v7",
    manual: true,
    origin: "film",
  });

  const duplicate = board("dup", {
    plan: plan("달을 빌려 가는 가게", baseShots),
    parent: "v7",
    manual: true,
    origin: "duplicate",
  });

  const edit = board("edit", {
    plan: plan("달을 빌려 가는 가게", baseShots),
    parent: "v7",
    manual: true,
    origin: "edit",
  });

  const copy = board("copy", {
    plan: plan("달을 빌려 가는 가게", baseShots),
    parent: "v7",
    manual: true,
    origin: "copy",
  });

  const one = board("one", {
    plan: plan("단일 대안", baseShots),
    feedbackId: "f-one",
    parent: "v7",
  });

  const optionA = board("alt-a", {
    plan: plan("대안 하나", baseShots),
    feedbackId: "f-two",
    index: 0,
    parent: "v7",
  });

  const optionB = board("alt-b", {
    plan: plan("대안 둘", baseShots),
    feedbackId: "f-two",
    index: 1,
    parent: "v7",
  });

  const book = bookOf([parent, film, duplicate, edit, copy, one, optionA, optionB], "v7");

  expect(rowOrigin(undefined, book)).toBeUndefined();
  expect(rowOrigin(film, book)).toBe("film");
  expect(rowOrigin(duplicate, book)).toBe("duplicate");
  expect(rowOrigin(edit, book)).toBe("edit");
  expect(rowOrigin(copy, book)).toBe("edit");
  expect(rowOrigin(one, book)).toBeUndefined();
  expect(rowOrigin(optionA, book)).toBe("option");
  expect(rowOrigin(optionB, book)).toBe("option");
});
