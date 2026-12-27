import { expect, test } from "bun:test";

import { ReactFlowProvider, useReactFlowStoreApi } from "@xyflow/react";
import { Result } from "effect";
import { act, createElement, useLayoutEffect, useState } from "react";

import { applyCanvasOps } from "../src/core/planningCanvas.ts";
import type { Concept, Shot, StoryboardEdit } from "../src/core/storyboard.ts";
import { marqueeSelection } from "../web/src/components/editor/canvas-board.ts";
import { dragPreview, gripMoves, useCanvasDrag } from "../web/src/components/editor/canvas-drag.ts";
import {
  buildCanvasNodes,
  freeNodeId,
  openHistoryVersion,
  panToRows,
  rowBoxOf,
  rowNodeId,
  shotNodeId,
  takeHistoryViewport,
  TEMP_ROW_NODE_ID,
  type CanvasFlowNode,
  type CanvasNodesInput,
} from "../web/src/components/editor/canvas-nodes.ts";
import type { CompareState } from "../web/src/components/editor/creative-page.ts";
import { composeLookup, targetMapOf } from "../web/src/components/editor/figures/figure-resolve.ts";
import { canvasTargets } from "../web/src/components/editor/figures/figure-targets.ts";
import { figureTools } from "../web/src/components/editor/figures/figure-tools.ts";
import { EditorSessions } from "../web/src/lib/editor-sessions.ts";
import { timeline } from "../web/src/lib/storyboard.ts";
import { shotOf } from "./adoptionFixtures.ts";
import { installFakeWindow } from "./canvasWindowDom.ts";
import { book, controller, itemWith, page, version } from "./canvasWindowPlanning.ts";
import { editor, saving } from "./editorTabsSupport.ts";

installFakeWindow();

const shot = (id: string, line = ""): Shot => ({ ...shotOf(id, 3), line });

const plan = (title: string, shots: readonly Shot[]): Concept => ({
  title,
  why: "Why",
  shots: [...shots],
});

test("the working row is the row on the current version, not the viewed row", () => {
  const baseShots = [shot("cut-1"), shot("cut-2")];
  const shown = plan("영상에서 가져온 콘티", baseShots);

  const base = {
    ...version("v7"),
    value: { kind: "board", plan: plan("Return", baseShots) },
  } as const;

  const edited = plan("Return", [baseShots[0]!, shot("cut-2", "(대사 없음 · 오르골만)")]);

  const edit = {
    ...version("v9", "v7"),
    manual: true,
    origin: "edit",
    value: { kind: "board", plan: edited },
  } as const;

  const film = {
    ...version("v10", "v7"),
    manual: true,
    origin: "film",
    value: { kind: "board", plan: shown },
  } as const;

  const { nodes } = buildCanvasNodes({
    ...nodesInput({ plan: shown, shown, compare: undefined }),
    canvas: {
      items: [
        { id: "main", kind: "row", x: 0, y: 0, version: "v9" },
        { id: "film", kind: "row", x: 0, y: 440, version: "v10" },
      ],
    },
    book: book("v9", [base, edit, film]),
    pageKey: "v10",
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
  beats: timeline(fields.shown?.shots ?? []),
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
  dispatch: () => {},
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

  if (!active) throw new Error("Expected a temporary row");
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

test("binding follows the displayed cuts and live row drag in paint order, never the temporary row", () => {
  const saved = plan("Saved", [shot("old")]);
  const { id: _, ...legacy } = shot("legacy");
  const shown = plan("Before", [legacy, shot("shown")]);
  const input = nodesInput({ plan: saved, shown, compare: undefined });
  input.book = {
    ...input.book,
    versions: [{ ...version("v1"), value: { kind: "board", plan: saved } }],
  };
  input.canvas = {
    items: [
      { kind: "row", id: "active", version: "v2", x: 0, y: 0 },
      { kind: "note", id: "note", text: "", x: 20, y: 30, w: 310 },
      { kind: "row", id: "back", version: "v1", x: 0, y: 0 },
    ],
  };

  const layout = buildCanvasNodes(input);
  const drag = { id: rowNodeId("active"), position: { x: 100, y: 20 } };
  const { nodes, targets } = dragPreview(layout, [], drag, undefined);
  expect(targets).toEqual(canvasTargets(nodes));

  expect(targets.map((box) => box.target)).toEqual([
    { row: "back", cut: "old" },
    { row: "active", cut: "shown" },
    { item: "note" },
  ]);
  expect(targets[1]).toMatchObject({ x: 418, y: 84, w: 266, h: 312 });

  for (const [id, index, x, y] of [
    [rowNodeId("back"), 0, 116, 84],
    [shotNodeId("shown", 2), 1, 100, 20],
  ] as const) {
    const live = dragPreview(layout, [], { ...drag, id }, undefined);
    expect(live.targets[index]).toMatchObject({ x, y });
    expect(live.targets).toEqual(canvasTargets(live.nodes));
  }

  const offset = { ids: ["note"], dx: 6, dy: -9 };
  const preview = dragPreview(layout, [], undefined, offset);
  expect(preview.targets.at(-1)).toMatchObject({ x: 26, y: 21, w: 310 });
  expect(preview.nodes.find((node) => node.id === freeNodeId("note"))?.position).toEqual({
    x: 26,
    y: 21,
  });
  const temp = buildCanvasNodes({ ...input, pageKey: "unplaced" });
  expect(temp.targets.some((box) => "cut" in box.target && box.target.cut === "shown")).toBe(false);
});

type Store = ReturnType<typeof useReactFlowStoreApi<CanvasFlowNode>>;

function positions(store: Store) {
  return [...store.nodesStore.getState().nodeLookup.values()].map(({ id, position, internals }) => [
    id,
    position,
    internals.positionAbsolute,
    internals.userNode.position,
  ]);
}

test("detached drag tracks React Flow positions, snaps back and forgets a removed grip", async () => {
  const shown = plan("Shots", [shot("one"), shot("two")]);
  const input = nodesInput({ plan: shown, shown, compare: undefined });
  input.canvas = {
    items: [
      { kind: "row", id: "active", version: "v2", x: 30, y: 50 },
      { kind: "row", id: "back", version: "v1", x: -80, y: 10 },
      ...["a", "b", "c"].map((id, x) => ({ kind: "note" as const, id, text: "", x, y: 20 })),
    ],
  };
  const layout = buildCanvasNodes(input);
  const selected = ["a", "b"];
  const frames = new Map<number, FrameRequestCallback>();

  const win: Pick<Window, "requestAnimationFrame" | "cancelAnimationFrame"> = {
    requestAnimationFrame: (cb) => frames.set(frames.size + 1, cb).size,
    cancelAnimationFrame: (id) => frames.delete(id),
  };

  let live: Store,
    reference: Store,
    scene: ReturnType<typeof useCanvasDrag>,
    replace: (next: typeof layout) => void;

  function Reference() {
    const store = useReactFlowStoreApi<CanvasFlowNode>();
    useLayoutEffect(() => {
      reference = store;
    });

    return null;
  }

  function Probe() {
    const [current, setCurrent] = useState(layout);
    const store = useReactFlowStoreApi<CanvasFlowNode>();
    // SAFETY: The drag hook only schedules and cancels frames on this window.
    const drag = useCanvasDrag(current, selected, win as Window);
    useLayoutEffect(() => {
      replace = setCurrent;
      live = store;
      scene = drag;
    }, [drag, store]);
    useLayoutEffect(() => store.optionsStore.getState().setNodes(current.nodes), [current, store]);

    return createElement(ReactFlowProvider, null, createElement(Reference));
  }

  const tree = createElement(ReactFlowProvider, null, createElement(Probe));
  const opened = await controller(page, itemWith([page.feedback]), false, true, tree);
  const position = { x: 110, y: 220 };
  // SAFETY: Neither drag callback reads mouse-specific fields.
  const event = new Event("mousemove") as MouseEvent;
  const offset = { ids: ["b"], dx: 4, dy: -9 };

  function start(id: string) {
    const node = layout.nodes.find((n) => n.id === id)!;
    scene.onNodeDragStart(event, node, [node]);
    scene.onNodeDrag(event, { ...node, position }, [node]);
  }

  function check(expected: CanvasFlowNode[]) {
    expect(frames.size).toBe(1);
    frames.get(1)!(0);
    frames.clear();
    reference.optionsStore.getState().setNodes(expected);
    expect(positions(live)).toEqual(positions(reference));
  }

  try {
    const resting = positions(live!);

    for (const id of [
      rowNodeId("active"),
      rowNodeId("back"),
      shotNodeId("one", 1),
      freeNodeId("c"),
      freeNodeId("a"),
    ]) {
      start(id);
      check(dragPreview(layout, selected, { id, position }, undefined).nodes);
      scene!.finish();
      scene!.restore();
      expect(positions(live!)).toEqual(resting);
    }

    start(freeNodeId("a"));
    scene!.finish();
    expect(frames.size).toBe(0);
    start(freeNodeId("a"));

    const next = buildCanvasNodes({
      ...input,
      canvas: { items: input.canvas.items.filter((i) => i.id !== "a") },
    });

    await act(() => replace(next));
    expect(frames.size).toBe(0);
    const afterRemoval = positions(live!);
    figureTools.set({ gesture: true, drag: offset });
    check(dragPreview(next, [], undefined, offset).nodes);
    figureTools.reset();
    expect(positions(live!)).toEqual(afterRemoval);
    expect(scene!.finish().board).toBe(next);
  } finally {
    figureTools.reset();
    await opened.unmount();
  }
});

const bindBox = (item: string, x: number) => ({
  target: { item },
  x,
  y: 0,
  w: 10,
  h: 10,
  outline: "roundrect" as const,
  radius: 2,
});

test("connector bindings resolve dragged cards, resting cards and figures together", () => {
  const lookup = composeLookup(
    targetMapOf([bindBox("moving", 10), bindBox("still", 20)]),
    targetMapOf([bindBox("figure-1", 30)]),
    targetMapOf([bindBox("moving", 40)]),
  );

  expect(lookup({ item: "moving" })?.x).toBe(40);
  expect(lookup({ item: "still" })?.x).toBe(20);
  expect(lookup({ item: "figure-1" })?.x).toBe(30);
});

test("a grip moves selected cards and figures together without moving a selected row", () => {
  const shown = plan("Board", [shot("a")]);
  const input = nodesInput({ plan: shown, shown, compare: undefined });
  const note = { kind: "note", id: "a", text: "", x: 10, y: 10 } as const;
  const selected = ["row", "a", "b", "c", "connector"];
  input.canvas = {
    items: [
      { kind: "row", id: "row", version: "v2", x: 0, y: 0 },
      note,
      { kind: "cut", id: "b", x: 40, y: 50, shot: shot("loose") },
      { kind: "rect", id: "c", x: 100, y: 100, w: 80, h: 80, rev: 3 },
      {
        kind: "arrow",
        id: "connector",
        x: 140,
        y: 140,
        start: { x: 0, y: 0, bind: { to: "c" } },
        end: { x: 270, y: 0, bind: { to: "stationary" } },
      },
      { kind: "rect", id: "stationary", x: 400, y: 130, w: 20, h: 20 },
    ],
  };
  const layout = buildCanvasNodes(input);
  const drag = { id: freeNodeId(note.id), position: { x: 14, y: -20 } };
  const preview = dragPreview(layout, selected, drag, undefined);
  expect(preview.figures[0]).toMatchObject({ x: 104, y: 70 });
  expect(preview.targets.at(-1)).toMatchObject({ target: { item: "b" }, x: 44, y: 20 });
  const link = preview.figures.find((item) => item.kind === "arrow")!;
  expect(link.end.bind).toBeUndefined();
  const ops = gripMoves(layout, note, drag.position, selected);
  const moved = Result.getOrThrow(applyCanvasOps(input.canvas, ops, []));
  const arrow = moved.items.find((item) => item.kind === "arrow")!;

  expect(arrow.start.bind?.to).toBe("c");
  expect(arrow.end.bind).toBeUndefined();
  expect(moved.items.filter((item) => item.kind !== "arrow").map(({ x, y }) => [x, y])).toEqual([
    [0, 0],
    [14, -20],
    [44, 20],
    [104, 70],
    [400, 130],
  ]);
});

test("a grip drag from the board it began on is refused once another writer changed a dragged card", () => {
  const shown = plan("Board", [shot("a")]);
  const input = nodesInput({ plan: shown, shown, compare: undefined });
  const card = { kind: "note", id: "a", text: "", x: 10, y: 10, rev: 2 } as const;
  const other = { kind: "note", id: "b", text: "", x: 40, y: 10, rev: 3 } as const;
  input.canvas = { items: [card, other] };
  const ops = gripMoves(buildCanvasNodes(input), card, { x: 30, y: 30 }, ["a", "b"]);
  const edited = { items: [card, { ...other, text: "agent", rev: 4 }] };

  expect(Result.isSuccess(applyCanvasOps(input.canvas, ops, []))).toBeTrue();
  expect(Result.isFailure(applyCanvasOps(edited, ops, []))).toBeTrue();
});

test("the marquee and removal use the visible shaft to a note, not a stale arrow endpoint or hollow interior", () => {
  const shown = plan("Board", [shot("a")]);
  const input = nodesInput({ plan: shown, shown, compare: undefined });
  input.canvas = {
    items: [
      { kind: "note", id: "note", x: 200, y: 0, text: "" },
      { kind: "rect", id: "frame", x: 0, y: -50, w: 300, h: 300 },
      {
        kind: "arrow",
        id: "arrow",
        x: 0,
        y: 88,
        start: { x: 0, y: 0 },
        end: { x: 10, y: 0, bind: { to: "note" } },
      },
    ],
  };
  const { nodes, boxes, active } = buildCanvasNodes(input);
  const area = { x: 150, y: 84, width: 10, height: 10 };

  expect(marqueeSelection(area, boxes, active).items).toEqual(["arrow"]);
  expect(boxes.find((box) => box.id === "arrow")?.width).toBeGreaterThan(190);
  const note = nodes.find((node) => node.type === "free")!;
  const after = Result.getOrThrow(applyCanvasOps(input.canvas, note.data.removeOps(), []));
  const arrow = after.items.find((item) => item.kind === "arrow")!;

  expect(arrow.end.bind).toBeUndefined();
  expect(arrow.x + arrow.end.x).toBeCloseTo(200 - 5 - 0.5);
});
