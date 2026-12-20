import { expect, test } from "bun:test";

import type { PlanVersion, Planning } from "../src/core/planning.ts";
import type { Concept, Shot, StoryboardEdit } from "../src/core/storyboard.ts";
import {
  buildCanvasNodes,
  openHistoryVersion,
  panToRows,
  rowBoxOf,
  rowNodeId,
  takeHistoryViewport,
  TEMP_ROW_NODE_ID,
  type CanvasNodesInput,
} from "../web/src/components/editor/canvas-nodes.ts";
import type { CompareState } from "../web/src/components/editor/creative-page.ts";
import { EditorSessions } from "../web/src/lib/editor-sessions.ts";
import type { StorySend } from "../web/src/lib/story-machine.ts";
import { timeline } from "../web/src/lib/storyboard.ts";
import { editor, saving } from "./editorTabsSupport.ts";

const shot = (id: string, line = ""): Shot => ({
  id,
  seconds: 3,
  sketch: "🌙",
  visual: `${id} visual`,
  line,
  purpose: `${id} purpose`,
});

const plan = (title: string, shots: readonly Shot[]): Concept => ({
  title,
  why: "Why",
  shots: [...shots],
});

const board = (
  id: string,
  fields: {
    readonly plan: Concept;
    readonly parent?: string;
    readonly manual?: true;
    readonly origin?: PlanVersion["origin"];
  },
): PlanVersion => {
  const { plan: concept, parent, manual, origin } = fields;

  return {
    id,
    feedbackId: id.replace(/^v/, "f"),
    index: 0,
    at: "2026-12-18T00:00:00.000Z",
    ...(parent !== undefined && { parent }),
    ...(manual !== undefined && { manual }),
    ...(origin !== undefined && { origin }),
    value: { kind: "board", plan: concept },
  };
};

const dispatch: StorySend = () => {};

test("the working row is the row on the current version, not the viewed row", () => {
  const baseShots = [shot("cut-1"), shot("cut-2")];
  const base = board("v7", { plan: plan("Return", baseShots) });

  const edit = board("v9", {
    plan: plan("Return", [baseShots[0]!, shot("cut-2", "(대사 없음 · 오르골만)")]),
    parent: "v7",
    manual: true,
    origin: "edit",
  });

  const film = board("v10", {
    plan: plan("영상에서 가져온 콘티", baseShots),
    parent: "v7",
    manual: true,
    origin: "film",
  });

  const book: Planning = {
    version: 1,
    created: "2026-12-18T00:00:00.000Z",
    current: "v9",
    versions: [base, edit, film],
    drafts: [],
  };

  const shown = plan("영상에서 가져온 콘티", baseShots);

  const { nodes } = buildCanvasNodes({
    canvas: {
      items: [
        { id: "main", kind: "row", x: 0, y: 0, version: "v9" },
        { id: "film", kind: "row", x: 0, y: 440, version: "v10" },
      ],
    },
    book,
    pageKey: "v10",
    plan: shown,
    shown,
    beats: timeline(shown.shots),
    editing: false,
    locked: false,
    blocked: false,
    pan: false,
    comparing: false,
    previewing: false,
    updated: false,
    compare: undefined,
    index: 0,
    selection: undefined,
    selectedItems: [],
    selectItem: () => {},
    edit: undefined,
    choose: () => {},
    cancel: () => {},
    dispatch,
    change: () => {},
    refit: () => {},
  });

  const rows = nodes.filter((node) => node.type === "row");
  const main = rows.find((node) => node.id === rowNodeId("main"));
  const viewed = rows.find((node) => node.id === rowNodeId("film"));

  expect(main?.data.working).toBe(true);
  expect(main?.data.kind).toBe("inactive");
  expect(viewed?.data.working).toBe(false);
  expect(viewed?.data.kind).toBe("active");
});

const nodesInput = (
  fields: Pick<CanvasNodesInput, "plan" | "shown" | "compare"> &
    Partial<Pick<CanvasNodesInput, "edit" | "comparing" | "updated">>,
): CanvasNodesInput => ({
  canvas: { items: [] },
  book: { version: 1, created: "2026-12-18T00:00:00.000Z", versions: [], drafts: [] },
  pageKey: "v2",
  beats: timeline(fields.shown.shots),
  editing: false,
  locked: false,
  blocked: false,
  pan: false,
  comparing: false,
  previewing: false,
  updated: true,
  index: 0,
  selection: undefined,
  selectedItems: [],
  selectItem: () => {},
  edit: undefined,
  choose: () => {},
  cancel: () => {},
  dispatch,
  change: () => {},
  refit: () => {},
  ...fields,
});

test("a history click opens a wide temporary row at readable zoom once, not on restore or rerender", async () => {
  const shown = plan(
    "Earlier",
    Array.from({ length: 6 }, (_, i) => shot(`cut-${i}`)),
  );

  const input = nodesInput({ plan: shown, shown, compare: undefined });
  input.canvas = { items: [{ kind: "row", id: "main", version: "v3", x: 0, y: 0 }] };
  const { nodes, active } = buildCanvasNodes(input);
  const { sessions, written } = saving();
  const session = editor(sessions, "news");
  const pane = { width: 900, height: 600 };

  openHistoryVersion(session, { id: "f2", index: 0, version: input.pageKey, kind: "board" });
  await Promise.resolve();
  const restored = editor(new EditorSessions("/work", written.json), "news");

  expect(restored.get("storyPick")?.version).toBe(input.pageKey);
  expect(takeHistoryViewport(restored, input.pageKey, nodes, pane)).toBeUndefined();

  const viewport = takeHistoryViewport(session, input.pageKey, nodes, pane)!;

  expect(viewport).toBeDefined();
  expect(viewport.zoom).toBeGreaterThanOrEqual(0.66);
  expect(viewport.x + active.x * viewport.zoom).toBeWithin(0, pane.width / 4);
  expect(viewport.y + active.y * viewport.zoom).toBeWithin(0, pane.height);
  expect(
    takeHistoryViewport(session, input.pageKey, buildCanvasNodes(input).nodes, pane),
  ).toBeUndefined();
});

test("a temporary row with its center visible but header clipped pans only the missing margin", () => {
  const shown = plan(
    "Earlier",
    Array.from({ length: 7 }, (_, i) => shot(`cut-${i}`)),
  );

  const input = nodesInput({ plan: shown, shown, compare: undefined });
  input.canvas = { items: [{ kind: "row", id: "main", version: "v3", x: 0, y: 0 }] };
  const row = rowBoxOf(buildCanvasNodes(input).nodes, TEMP_ROW_NODE_ID)!;
  const pane = { width: 1408, height: 800 };
  const viewport = { x: 24, y: -17 - row.y * 0.66, zoom: 0.66 };
  const next = panToRows([row], pane, viewport, 24);

  expect(next).toEqual({ ...viewport, y: viewport.y + 41 });
  expect(panToRows([row], pane, next, 24)).toEqual(next);
});

const shotNode = (nodes: ReturnType<typeof buildCanvasNodes>["nodes"], id: string) =>
  nodes.find((node) => node.id === `shot:${id}`);

const userEdit = () => {
  const original: Concept = plan("Return", [shot("cut-1"), shot("cut-2")]);
  const versionPlan = plan("Return", [shot("cut-1", "AI rewrite"), shot("cut-2")]);
  const edited = plan("Return", [shot("cut-1", "AI rewrite"), shot("cut-2", "my edit")]);
  const edit: StoryboardEdit = { plan: original, selected: [1], shotIds: ["cut-1"] };
  const compare: CompareState = { kind: "mine", plan: versionPlan, changed: ["cut-2"] };

  return { versionPlan, edited, edit, compare };
};

test("after the user's own edit, the changed mark is on the user's cut, not the AI's", () => {
  const { edited, edit, compare } = userEdit();

  const { nodes } = buildCanvasNodes(nodesInput({ plan: edited, shown: edited, compare, edit }));

  expect(shotNode(nodes, "cut-2")?.data).toMatchObject({ changed: true, active: false });
  expect(shotNode(nodes, "cut-1")?.data).toMatchObject({ changed: false, active: false });
});

test("comparing the user's edit highlights the changed cut in the version before it", () => {
  const { edited, versionPlan, edit, compare } = userEdit();

  const { nodes } = buildCanvasNodes(
    nodesInput({ plan: edited, shown: versionPlan, compare, edit, comparing: true }),
  );

  expect(shotNode(nodes, "cut-2")?.data).toMatchObject({ active: true, changed: false });
  expect(shotNode(nodes, "cut-1")?.data).toMatchObject({ active: false, changed: false });
});

test("the edit selection ring shows only while its result is pending", () => {
  const original = plan("Return", [shot("cut-1")]);
  const edit: StoryboardEdit = { plan: original, selected: [1], shotIds: ["cut-1"] };

  const done = buildCanvasNodes(
    nodesInput({ plan: original, shown: original, compare: undefined, edit, updated: true }),
  );

  const pending = buildCanvasNodes(
    nodesInput({ plan: original, shown: original, compare: undefined, edit, updated: false }),
  );

  expect(shotNode(done.nodes, "cut-1")?.data).toMatchObject({ active: false, changed: false });
  expect(shotNode(pending.nodes, "cut-1")?.data).toMatchObject({ active: true, changed: false });
});
