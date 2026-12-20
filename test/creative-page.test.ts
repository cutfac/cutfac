import { expect, test } from "bun:test";

import type { PlanVersion } from "../src/core/planning.ts";
import type { Concept, Shot, StoryboardEdit } from "../src/core/storyboard.ts";
import {
  compareBase,
  compareView,
  shownPlan,
  storyPageBlocked,
  type CompareInput,
  type CompareState,
} from "../web/src/components/editor/creative-page.ts";

test("a merge preview closes the planning page so the stage and its banner show", () => {
  const clear = { editing: false, history: false, preview: false, merging: false };

  expect(storyPageBlocked(clear)).toBe(false);
  expect(storyPageBlocked({ ...clear, editing: true })).toBe(true);
  expect(storyPageBlocked({ ...clear, history: true })).toBe(true);
  expect(storyPageBlocked({ ...clear, preview: true })).toBe(true);
  expect(storyPageBlocked({ ...clear, merging: true })).toBe(true);
});

const shot = (id: string, line = ""): Shot => ({
  id,
  seconds: 3,
  sketch: "🌙",
  visual: `${id} visual`,
  line,
  purpose: `${id} purpose`,
});

const plan = (shots: readonly Shot[]): Concept => ({
  title: "Return",
  why: "Why",
  shots: [...shots],
});

const board = (
  id: string,
  concept: Concept,
  fields: {
    readonly parent?: string;
    readonly manual?: true;
    readonly origin?: PlanVersion["origin"];
  } = {},
): PlanVersion => ({
  id,
  feedbackId: id.replace(/^v/, "f"),
  index: 0,
  at: "2026-12-18T00:00:00.000Z",
  ...(fields.parent !== undefined && { parent: fields.parent }),
  ...(fields.manual !== undefined && { manual: fields.manual }),
  ...(fields.origin !== undefined && { origin: fields.origin }),
  value: { kind: "board", plan: concept },
});

const editFor = (base: Concept, shotIds: readonly string[]): StoryboardEdit => {
  const selected = shotIds.map((id) => base.shots.findIndex((entry) => entry.id === id) + 1);
  const [first, ...rest] = selected;

  return {
    plan: base,
    selected: [first ?? 1, ...rest],
    shotIds: [...shotIds],
  };
};

const compareWith = (
  input: Partial<CompareInput> & Pick<CompareInput, "book" | "edit" | "base" | "plan">,
) =>
  compareBase({
    version: undefined,
    local: undefined,
    saved: undefined,
    updated: false,
    ...input,
  });

test("a user edit after an AI revision compares against the version, not the AI's request", () => {
  const original = plan([shot("cut-1"), shot("cut-2")]);
  const revised = [shot("cut-1", "AI rewrite"), shot("cut-2")];
  const versionPlan = plan(revised);
  const version = board("v2", versionPlan);
  const edited = plan([revised[0]!, shot("cut-2", "my edit")]);

  const compare = compareWith({
    book: { versions: [version] },
    version,
    edit: editFor(original, ["cut-1"]),
    local: edited,
    base: versionPlan,
    plan: edited,
    updated: true,
  });

  expect(compare?.kind).toBe("mine");
  expect(compare?.plan).toBe(versionPlan);
  expect(compare?.changed).toEqual(["cut-2"]);
});

test("a workspace draft after an AI revision compares against the saved version", () => {
  const original = plan([shot("cut-1"), shot("cut-2")]);
  const revised = [shot("cut-1", "AI rewrite"), shot("cut-2")];
  const versionPlan = plan(revised);
  const version = board("v2", versionPlan);
  const edited = plan([revised[0]!, shot("cut-2", "my edit")]);

  const compare = compareWith({
    book: { versions: [version] },
    version,
    edit: editFor(original, ["cut-1"]),
    saved: { base: "v2", token: "draft-token", value: { kind: "board", plan: edited } },
    base: versionPlan,
    plan: edited,
    updated: true,
  });

  expect(compare?.kind).toBe("mine");
  expect(compare?.plan).toBe(versionPlan);
  expect(compare?.changed).toEqual(["cut-2"]);
});

test("a saved manual edit compares against the storyboard it was edited from", () => {
  const original = plan([shot("cut-1"), shot("cut-2")]);
  const parentPlan = plan([shot("cut-1", "AI rewrite"), shot("cut-2")]);
  const parent = board("v2", parentPlan);
  const editedPlan = plan([shot("cut-1", "AI rewrite"), shot("cut-2", "my edit")]);
  const version = board("v3", editedPlan, { parent: "v2", manual: true, origin: "edit" });

  const compare = compareWith({
    book: { versions: [parent, version] },
    version,
    edit: editFor(original, ["cut-1"]),
    base: editedPlan,
    plan: editedPlan,
    updated: true,
  });

  expect(compare?.kind).toBe("mine");
  expect(compare?.plan).toBe(parentPlan);
  expect(compare?.changed).toEqual(["cut-2"]);
});

test("an AI revision with no later edit compares against its request", () => {
  const original = plan([shot("cut-1"), shot("cut-2")]);
  const revised = plan([shot("cut-1", "AI rewrite"), shot("cut-2")]);
  const version = board("v2", revised);

  const compare = compareWith({
    book: { versions: [version] },
    version,
    edit: editFor(original, ["cut-1"]),
    base: revised,
    plan: revised,
    updated: true,
  });

  expect(compare).toEqual({ kind: "agent", plan: original, changed: ["cut-1"] });
});

test("added and removed cuts count as changed", () => {
  const original = plan([shot("cut-1"), shot("cut-2")]);
  const versionPlan = plan([shot("cut-1"), shot("cut-2")]);
  const version = board("v2", versionPlan);
  const edited = plan([shot("cut-1"), shot("cut-3", "new")]);

  const compare = compareWith({
    book: { versions: [version] },
    version,
    edit: editFor(original, ["cut-1"]),
    local: edited,
    base: versionPlan,
    plan: edited,
    updated: false,
  });

  expect(compare?.changed).toEqual(["cut-2", "cut-3"]);
});

test("nothing to compare leaves the toggle hidden", () => {
  const original = plan([shot("cut-1")]);

  expect(
    compareWith({
      book: { versions: [] },
      edit: editFor(original, ["cut-1"]),
      base: original,
      plan: original,
    }),
  ).toBeUndefined();
});

test("copies and duplicates compare against what they copied, not the agent's request", () => {
  const original = plan([shot("cut-1"), shot("cut-2")]);
  const revised = [shot("cut-1", "AI rewrite"), shot("cut-2")];
  const versionPlan = plan(revised);
  const ai = board("v2", versionPlan);
  const editedPlan = plan([revised[0]!, shot("cut-2", "my edit")]);
  const edit = board("v3", editedPlan, { parent: "v2", manual: true, origin: "edit" });
  const duplicate = board("v4", editedPlan, { parent: "v3", manual: true, origin: "duplicate" });
  const request = editFor(original, ["cut-1"]);

  expect(
    compareWith({
      book: { versions: [ai, edit, duplicate] },
      version: duplicate,
      edit: request,
      base: editedPlan,
      plan: editedPlan,
      updated: true,
    }),
  ).toBeUndefined();

  const moved = plan([revised[0]!, shot("cut-2", "moved")]);
  const copy = board("v5", moved, { parent: "v2", manual: true, origin: "copy" });

  const compare = compareWith({
    book: { versions: [ai, copy] },
    version: copy,
    edit: request,
    base: moved,
    plan: moved,
    updated: true,
  });

  expect(compare?.kind).toBe("mine");
  expect(compare?.plan).toBe(versionPlan);
  expect(compare?.changed).toEqual(["cut-2"]);

  const film = board("v6", moved, { parent: "v2", manual: true, origin: "film" });

  expect(
    compareWith({
      book: { versions: [ai, film] },
      version: film,
      edit: request,
      base: moved,
      plan: moved,
      updated: true,
    }),
  ).toBeUndefined();
});

test("matching plans hide the toggle", () => {
  const original = plan([shot("cut-1"), shot("cut-2")]);
  const revised = plan([shot("cut-1", "AI rewrite"), shot("cut-2")]);
  const version = board("v2", revised);
  const request = editFor(original, ["cut-1"]);

  const checkpoint = board("v3", revised, { parent: "v2", manual: true, origin: "edit" });

  expect(
    compareWith({
      book: { versions: [version, checkpoint] },
      version: checkpoint,
      edit: request,
      base: revised,
      plan: revised,
      updated: true,
    }),
  ).toBeUndefined();

  expect(
    compareWith({
      book: { versions: [version] },
      version,
      edit: { plan: revised, selected: [1], shotIds: ["cut-1"] },
      base: revised,
      plan: revised,
      updated: true,
    }),
  ).toBeUndefined();
});

test("an identical draft still compares the version with its own before", () => {
  const original = plan([shot("cut-1"), shot("cut-2")]);
  const revised = plan([shot("cut-1", "AI rewrite"), shot("cut-2")]);
  const version = board("v2", revised);
  const request = editFor(original, ["cut-1"]);

  const compare = compareWith({
    book: { versions: [version] },
    version,
    edit: request,
    local: revised,
    base: revised,
    plan: revised,
    updated: true,
  });

  expect(compare?.kind).toBe("agent");
  expect(compare?.plan).toBe(original);
  expect(compare?.changed).toEqual(["cut-1"]);

  const savedCompare = compareWith({
    book: { versions: [version] },
    version,
    edit: request,
    saved: { base: "v2", token: "draft-token", value: { kind: "board", plan: revised } },
    base: revised,
    plan: revised,
    updated: true,
  });

  expect(savedCompare?.kind).toBe("agent");
});

test("a compare view whose before state is gone leaves comparing", () => {
  const compare: CompareState = {
    kind: "mine",
    plan: plan([shot("cut-1")]),
    changed: ["cut-1"],
  };

  expect(compareView(true, undefined)).toEqual({ comparing: false, cancel: true });
  expect(compareView(true, compare)).toEqual({ comparing: true, cancel: false });
  expect(compareView(false, compare)).toEqual({ comparing: false, cancel: false });
});

test("a user-edit compare shows the version's plan, not the AI request's", () => {
  const original = plan([shot("cut-1"), shot("cut-2")]);
  const versionPlan = plan([shot("cut-1", "AI rewrite"), shot("cut-2")]);
  const edited = plan([shot("cut-1", "AI rewrite"), shot("cut-2", "my edit")]);
  const version = board("v2", versionPlan);
  const edit = editFor(original, ["cut-1"]);

  const compare = compareWith({
    book: { versions: [version] },
    version,
    edit,
    local: edited,
    base: versionPlan,
    plan: edited,
    updated: true,
  });

  const page = { kind: "board" as const, plan: edited, edit, compare };

  expect(shownPlan(page, true)).toBe(versionPlan);
  expect(shownPlan(page, false)).toBe(edited);
});

test("raw comparing with no compare view keeps the current plan", () => {
  const original = plan([shot("cut-1"), shot("cut-2")]);
  const current = plan([shot("cut-1", "AI rewrite"), shot("cut-2")]);

  const page = {
    kind: "board" as const,
    plan: current,
    edit: editFor(original, ["cut-1"]),
    compare: undefined,
  };

  expect(shownPlan(page, true)).toBe(current);
  expect(shownPlan({ kind: "ideas" }, true)).toBeUndefined();
});
