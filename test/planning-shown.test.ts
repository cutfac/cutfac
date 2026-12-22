import { expect, spyOn, test } from "bun:test";

import { act, createElement } from "react";

import type { Planning } from "../src/core/planning.ts";
import type { CanvasItem } from "../src/core/planningCanvas.ts";
import type { ItemDetail, PlanningResult } from "../web/src/api.ts";
import type { CreativePage } from "../web/src/components/editor/creative-page.ts";
import { selectionDraftKey } from "../web/src/lib/story-machine.ts";
import { shotOf } from "./adoptionFixtures.ts";
import { note } from "./canvasHistorySupport.ts";
import { installFakeWindow } from "./canvasWindowDom.ts";
import { editors, itemWith, page, savedAt, settle, version } from "./canvasWindowPlanning.ts";
import { planningEditor } from "./planningStoreSupport.ts";

installFakeWindow();

const noop = () => {};

const shut = { ...page.plan, shots: [{ ...shotOf("door", 1), visual: "Shut" }] };

/** The book once someone else saved `shut` over the plan the page shows. */
const theirs = (items: readonly CanvasItem[] = []): Planning => ({
  ...savedAt(9, items),
  drafts: [{ base: page.key, token: "theirs", value: { kind: "board", plan: shut } }],
});

const row = { id: "main", kind: "row", version: page.key, x: 0, y: 0, rev: 8 } as const;

const sticky = { ...note("aside"), rev: 8 };

const receipt = (item: ItemDetail) =>
  ({ item, sent: "claude", feedbackId: "ask", warnings: [] }) as const;

const boardPlan = (shown: CreativePage) => (shown.kind === "board" ? shown.plan : undefined);

const chosenIdeas = (shown: CreativePage) => (shown.kind === "ideas" ? shown.selected : undefined);

for (const gesture of ["make", "adopt"] as const) {
  test(`a ${gesture} keeps the plan it was asked about while the row it places is saving`, async () => {
    const { toast } = await import("sonner");
    const { messages } = await import("../web/src/i18n/index.ts");
    const editor = await planningEditor(`placing ${gesture}`, savedAt(8, [sticky]));
    using errors = spyOn(toast, "error").mockReturnValue("");

    using save = spyOn(editor.api, "changePlanning").mockImplementation(async (_, change) => {
      const placed = change.kind === "canvas" ? change.ops[0] : undefined;

      if (placed?.op !== "add") throw new Error("the row was not placed first");

      return editor.serve(theirs([sticky, { ...placed.item, rev: 9 }]), "theirs");
    });

    using post = spyOn(editor.api, "requestEdit").mockResolvedValue(receipt(editor.disk()));

    try {
      const sent = await act(() =>
        gesture === "make" ? editor.canvas().make() : editor.canvas().adopt(["door"], "rev"),
      );

      expect([sent, post.mock.calls.length, save.mock.calls.length]).toEqual([false, 0, 1]);
      expect(boardPlan(editor.canvas().page)).toEqual(shut);
      expect(errors.mock.calls.at(-1)?.[0]).toBe(messages().creative.selectionChanged);
    } finally {
      await editor.close();
    }
  });
}

test("a request about a row stops when the plan that row shows changed under it", async () => {
  const { toast } = await import("sonner");
  const editor = await planningEditor("row draft", savedAt(8, [row]));
  const key = selectionDraftKey(undefined, [row.id]);
  editor.session.rememberPromptDrafts(page.key, new Map([[key, "Warmer"]]));
  const revise = editor.canvas().revise;
  editor.serve(theirs([row]), "theirs");
  using errors = spyOn(toast, "error").mockReturnValue("");
  using post = spyOn(editor.api, "requestEdit").mockResolvedValue(receipt(editor.disk()));

  try {
    await editor.reload();
    expect(await act(() => revise("Warmer", undefined, [row.id]))).toBeFalse();
    expect(post).not.toHaveBeenCalled();
    expect(editor.session.get("storyPromptDrafts").get(page.key)?.get(key)).toBe("Warmer");
    expect(errors).toHaveBeenCalledTimes(1);
  } finally {
    await editor.close();
  }
});

// The coordinates a straight arrow and this move resolve to differ by a hair across the round trip.
const arrow = {
  id: "look",
  kind: "arrow",
  x: 32.1,
  y: 543,
  rev: 8,
  start: { x: 0, y: 0 },
  end: { x: 10, y: 0, bind: { to: { row: row.id, cut: "door" } } },
} as const;

const bound = savedAt(8, [row, sticky, arrow]);

/** The arrow the board kept, with its bound end pointing at `to` instead. */
const rebind = (book: Planning, to: string): Planning => ({
  ...book,
  canvas: {
    items: (book.canvas?.items ?? []).map((item) =>
      item.id === arrow.id && item.kind === "arrow"
        ? { ...item, end: { ...item.end, bind: { to } } }
        : item,
    ),
  },
});

/** The board once the row landed somewhere else than where this editor put it. */
const elsewhere = (book: Planning): Planning => ({
  ...book,
  canvas: {
    items: (book.canvas?.items ?? []).map((item) =>
      item.id === row.id ? { ...item, x: 900 } : item,
    ),
  },
});

const arrowCases = {
  moved: { tail: "stands while the row it points into is still moving", goes: true },
  shifted: { tail: "stops once the row it points into landed elsewhere", goes: false },
  rebound: { tail: "stops once its end was bound somewhere else", goes: false },
} as const;

for (const scenario of ["moved", "shifted", "rebound"] as const) {
  test(`a request about an arrow ${arrowCases[scenario].tail}`, async () => {
    const { Result } = await import("effect");
    const { syncRowBindings } = await import("../src/core/canvasFigureEdit.ts");
    const { applyCanvasOps, canvasOf } = await import("../src/core/planningCanvas.ts");
    const { toast } = await import("sonner");
    const editor = await planningEditor(`arrow ${scenario}`, bound);
    const { canvas } = editor;
    const place = { op: "move", id: row.id, x: -327, y: 0 } as const;
    const answer = Promise.withResolvers<PlanningResult>();
    using errors = spyOn(toast, "error").mockReturnValue("");
    using writes = spyOn(editor.api, "changePlanning").mockReturnValue(answer.promise);
    using post = spyOn(editor.api, "requestEdit").mockResolvedValue(receipt(editor.disk()));

    const applied = applyCanvasOps(canvasOf(bound), [place], bound.versions, 9);

    const saved = syncRowBindings(bound, {
      ...bound,
      revision: 9,
      canvas: Result.getOrThrow(applied),
    });

    const answers = { moved: saved, shifted: elsewhere(saved), rebound: rebind(saved, sticky.id) };
    const book = answers[scenario];
    const landed = () => act(async () => answer.resolve(editor.serve(book, scenario)));

    try {
      let sent = Promise.resolve(false);
      act(() => {
        void canvas().sendOps([{ ...place, expected: { rev: row.rev } }]);
        sent = canvas().revise("Warmer", undefined, [arrow.id]);
      });
      await settle();
      await landed();
      const { goes } = arrowCases[scenario];

      expect([await sent, errors.mock.calls.length, post.mock.calls.length]).toEqual(
        goes ? [true, 0, 1] : [false, 1, 0],
      );

      if (goes) expect(post.mock.calls[0]?.[1].canvas).toEqual({ selected: [arrow.id] });
      expect(writes).toHaveBeenCalledTimes(1);
    } finally {
      await landed();
      await editor.close();
    }
  });
}

test("a whole-board chat stops when a note on it changed before the first POST", async () => {
  const { toast } = await import("sonner");
  const editor = await planningEditor("whole board chat", savedAt(8, [row, sticky]));
  const chat = editor.canvas().chat;
  const read = Promise.withResolvers<ItemDetail>();
  editor.reads.mockReturnValueOnce(read.promise);
  editor.serve(savedAt(9, [row, { ...note(sticky.id, 0, "theirs"), rev: 9 }]), "theirs");
  using errors = spyOn(toast, "error").mockReturnValue("");
  using post = spyOn(editor.api, "requestEdit").mockResolvedValue(receipt(editor.disk()));

  try {
    await act(async () => {
      editor.store.reload();
      const sent = chat("What comes next?");
      read.resolve(editor.disk());
      expect(await sent).toBeFalse();
    });
    expect([post.mock.calls.length, errors.mock.calls.length]).toEqual([0, 1]);
  } finally {
    await editor.close();
  }
});

test("a whole-board chat stands on the writes the board still has in flight", async () => {
  const { Result } = await import("effect");
  const { syncRowBindings } = await import("../src/core/canvasFigureEdit.ts");
  const { applyCanvasOps, canvasOf } = await import("../src/core/planningCanvas.ts");
  const { toast } = await import("sonner");
  const editor = await planningEditor("whole board write", bound);
  const { canvas } = editor;
  const place = { op: "move", id: row.id, x: -327, y: 0 } as const;
  const answer = Promise.withResolvers<PlanningResult>();
  using errors = spyOn(toast, "error").mockReturnValue("");
  using writes = spyOn(editor.api, "changePlanning").mockReturnValue(answer.promise);
  using post = spyOn(editor.api, "requestEdit").mockResolvedValue(receipt(editor.disk()));

  const applied = applyCanvasOps(canvasOf(bound), [place], bound.versions, 9);

  const moved = syncRowBindings(bound, {
    ...bound,
    revision: 9,
    canvas: Result.getOrThrow(applied),
  });

  const landed = () => act(async () => answer.resolve(editor.serve(moved, "moved")));

  try {
    let sent = Promise.resolve(false);
    act(() => {
      void canvas().sendOps([{ ...place, expected: { rev: row.rev } }]);
      sent = canvas().chat("What comes next?");
    });
    await settle();
    await landed();
    expect([await sent, errors.mock.calls.length, writes.mock.calls.length]).toEqual([true, 0, 1]);
    expect(post.mock.calls[0]?.[1].canvas).toEqual({ selected: [] });
  } finally {
    await landed();
    await editor.close();
  }
});

const ideas = [
  { title: "Door", hook: "Knock", premise: "Open", why: "Surprise", seconds: 5 },
  { title: "Window", hook: "Tap", premise: "Shut", why: "Quiet", seconds: 5 },
] as const;

/** The ideas version with `selected` chosen, as the board saved it under `token`. */
const pitched = (selected: readonly number[], token: string): Planning => ({
  ...savedAt(8),
  versions: [{ ...version(page.key), value: { kind: "ideas", ideas } }],
  drafts: [{ base: page.key, token, value: { kind: "ideas", selected } }],
});

/** The editor on an ideas page, read as `useStoryPage` reads it, with its planning controller. */
async function ideasEditor(id: string, book: Planning) {
  const { api } = await import("../web/src/api.ts");
  const { useStoryPage } = await import("../web/src/components/editor/creative-page.ts");
  const { useEditorSession } = await import("../web/src/lib/editor-session.ts");

  const { usePlanningController } =
    await import("../web/src/components/editor/planning-controller.tsx");

  const seen: Array<ReturnType<typeof usePlanningController>> = [];

  function Planner({ shown, data }: { shown: CreativePage; data: ItemDetail }) {
    seen.push(
      usePlanningController({
        page: shown,
        item: data,
        onRun: noop,
        agent: "claude",
        settings: {},
        busy: false,
      }),
    );

    return null;
  }

  function Probe({ data }: { data: ItemDetail }) {
    const shown = useStoryPage(data, useEditorSession().getRun());

    return shown ? createElement(Planner, { shown, data }) : null;
  }

  const item: ItemDetail = { ...itemWith([page.feedback], book), id };
  const opened = await editors(item, (data) => createElement(Probe, { data }));
  act(() => opened.session.set("storyPick", { id: page.feedback.id, index: 0, version: page.key }));

  return { ...opened, api, item, planner: () => seen.at(-1)! };
}

const served = (item: ItemDetail, planning: Planning, revision: string): ItemDetail => ({
  ...item,
  planning,
  revisions: { ...item.revisions, planning: revision },
});

test("Develop drops the request when another idea is chosen before the first POST", async () => {
  const { toast } = await import("sonner");
  const { messages } = await import("../web/src/i18n/index.ts");
  const opened = await ideasEditor("develop remote", pitched([0], "mine"));
  const { creative } = messages();
  using errors = spyOn(toast, "error").mockReturnValue("");
  using post = spyOn(opened.api, "requestEdit").mockResolvedValue(receipt(opened.item));

  try {
    expect(chosenIdeas(opened.planner().page)).toEqual([ideas[0]]);
    const remote = served(opened.item, pitched([1], "theirs"), "theirs");
    const read = Promise.withResolvers<ItemDetail>();
    opened.read.mockReturnValueOnce(read.promise);
    opened.serve(remote);

    await act(async () => {
      void opened.latest().reload();
      const sent = opened.planner().act("outline", creative.developBody);
      read.resolve(remote);
      expect(await sent).toBeFalse();
    });
    expect(post).not.toHaveBeenCalled();
    expect(errors.mock.calls.at(-1)?.[0]).toBe(creative.selectionChanged);
  } finally {
    await opened.unmount();
  }
});

test("Develop carries the idea just chosen on the page, saved by its own flush", async () => {
  const { messages } = await import("../web/src/i18n/index.ts");
  const opened = await ideasEditor("develop pick", pitched([0], "mine"));
  const picked = pitched([1], "picked");

  using save = spyOn(opened.api, "changePlanning").mockImplementation(async () => {
    opened.serve(served(opened.item, picked, "picked"));

    return { planning: picked, revision: "picked" };
  });

  using post = spyOn(opened.api, "requestEdit").mockResolvedValue(receipt(opened.item));

  try {
    await act(() => opened.planner().change({ kind: "ideas", selected: [1] }));
    expect(chosenIdeas(opened.planner().page)).toEqual([ideas[1]]);

    const sent = await act(() => opened.planner().act("outline", messages().creative.developBody));

    expect([sent, save.mock.calls.length]).toEqual([true, 1]);
    expect(post.mock.calls[0]?.[1].creative).toMatchObject({
      kind: "outline",
      ideas: [ideas[1]],
    });
  } finally {
    await opened.unmount();
  }
});
