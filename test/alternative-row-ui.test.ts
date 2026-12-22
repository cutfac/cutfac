import { expect, mock, spyOn, test } from "bun:test";

import { act, createElement } from "react";
import { createActor } from "xstate";

import { ROW_STEP, type CanvasOp, type CanvasRow } from "../src/core/planningCanvas.ts";
import type { RowPlace } from "../web/src/components/editor/canvas-board.ts";
import type { usePlanning } from "../web/src/components/editor/planning-context.ts";
import type { StoryTarget } from "../web/src/lib/storyboard.ts";
import { board, type FakeElement, installFakeWindow, main } from "./canvasWindowDom.ts";
import { page, version } from "./canvasWindowPlanning.ts";
import { plan } from "./cutFixtures.ts";
import { episode } from "./editorTabsSupport.ts";

installFakeWindow();

const selection: StoryTarget = { selected: [1] };

const alternative = () => import("../web/src/components/editor/alternative-row.ts");

test("only cuts from one versioned row outside preview offer another version", async () => {
  const { canTryAlternativeRow: can } = await alternative();
  const input = { page, selection, items: [], ends: [] };
  expect(can(input)).toBe(true);
  expect(can({ ...input, selection: { selected: [1, 3] } })).toBe(true);
  expect(can({ ...input, items: ["main", "other"], selection: undefined })).toBe(false);
  expect(can({ ...input, items: ["note"], selection: undefined })).toBe(false);
  expect(can({ ...input, items: ["note"] })).toBe(false);
  expect(can({ ...input, selection: { ...selection, figures: ["label"] } })).toBe(false);
  expect(can({ ...input, ends: [1] })).toBe(false);
  expect(can({ ...input, page: { kind: "blank", version: undefined } })).toBe(false);
  expect(can({ ...input, page: { ...page, version: undefined } })).toBe(false);
});

test("forked cuts follow explicit IDs, then source IDs, then position without carrying figure details", async () => {
  const { mapSelectedCutsToFork: map } = await alternative();
  const source = plan("a", "b", "c", "d");
  const fork = plan("b", "d", "new", "a");
  expect(
    map(
      source,
      {
        selected: [1, 2, 3, 4],
        shotIds: ["d", "missing", "c", "d"],
        styleFrames: true,
      },
      fork,
    ),
  ).toEqual({ selected: [1, 2, 3], shotIds: ["b", "d", "new"], styleFrames: true });
  expect(
    map(
      source,
      {
        selected: [1],
        figures: ["title"],
        subjects: "title",
        region: { x: 0, y: 0, w: 1, h: 1 },
      },
      fork,
    ),
  ).toEqual({ selected: [4], shotIds: ["a"] });
  expect(map(source, { selected: [4] }, plan("a"))).toBeUndefined();
});

test("a fork opens below its source, shifts neighbors using their latest revision and jumps to the same cut", async () => {
  const { createAlternativeRowFromCuts } = await alternative();
  const { EditorSession } = await import("../web/src/lib/editor-session.ts");
  const { itemStore } = await import("../web/src/lib/item-store.ts");

  const { focusedCompanion, focusedRow, forgetFocusedRow } =
    await import("../web/src/components/editor/story-viewport.ts");

  const session = new EditorSession();
  const source: CanvasRow = { kind: "row", id: "main", version: page.key, x: 90, y: 40 };
  const note = { kind: "note", id: "note", x: 90, y: 40 + ROW_STEP, text: "Wait", rev: 1 } as const;
  const canvas = { items: [source, note] };
  const item = { ...episode("alternative"), planning: { ...page.book, canvas } };
  const store = itemStore(item.id, item);
  const sent: CanvasOp[] = [];

  const fork = {
    ...version("v2", page.key),
    value: { kind: "board" as const, plan: plan("intro", "door") },
  };

  try {
    const created = await createAlternativeRowFromCuts({
      page,
      item,
      session,
      canvas,
      selection,
      async forkRow(row, place) {
        expect(row).toEqual(source);
        expect(place).toMatchObject({ x: 90, y: 40 + ROW_STEP });
        const copy = { kind: "row" as const, ...place, version: fork.id };

        const planning = {
          ...page.book,
          versions: [...page.book.versions, fork],
          canvas: { items: [source, { ...note, rev: 3 }, copy] },
        };

        await store.accept(store.ticket(), { planning }, ["planning"]);

        return place;
      },
      async sendOps(ops) {
        sent.push(...ops);

        return true;
      },
    });

    expect(created).toBe(true);
    expect(sent).toEqual([
      { op: "move", id: "note", x: 90, y: 40 + 2 * ROW_STEP, expected: { rev: 3 } },
    ]);
    expect(focusedRow(item.id)).toBe(`row:${store.data?.planning?.canvas?.items.at(-1)?.id}`);
    expect(focusedCompanion(item.id)).toBe("row:main");
    expect(session.get("storyJump")).toEqual({
      version: "v2",
      target: { selected: [2], shotIds: ["door"] },
      preserveFraming: true,
    });
    expect(session.get("storyPick")).toEqual({ id: "plan", index: 0, version: "v2" });
  } finally {
    forgetFocusedRow(item.id);
  }
});

test("a fork that lands after the selection, version or canvas changed leaves navigation alone", async () => {
  const { createAlternativeRowFromCuts } = await alternative();
  const { EditorSession } = await import("../web/src/lib/editor-session.ts");
  const { itemStore } = await import("../web/src/lib/item-store.ts");
  const { PlanningContext } = await import("../web/src/components/editor/planning-context.ts");

  const { StoryProvider, useStoryInteraction } =
    await import("../web/src/components/editor/story-interaction.tsx");

  const { focusedCompanion, focusedRow, forgetFocusedRow } =
    await import("../web/src/components/editor/story-viewport.ts");

  type Session = InstanceType<typeof EditorSession>;

  type Interaction = ReturnType<typeof useStoryInteraction>;

  type Dispatch = Interaction["dispatch"];

  type Planning = NonNullable<ReturnType<typeof usePlanning>>;

  const moves: ReadonlyArray<readonly [string, (session: Session, dispatch: Dispatch) => void]> = [
    ["cancel", (_session, dispatch) => dispatch({ type: "cancel" })],
    ["canvas-items", (_session, dispatch) => dispatch({ type: "select", items: ["note"] })],
    [
      "cut-figures",
      (_session, dispatch) =>
        dispatch({ type: "select", target: { selected: [1], figures: ["label"] } }),
    ],
    ["version", (session) => session.set("storyPick", { id: "plan", index: 0, version: "v1" })],
    ["canvas-close", (session) => session.navigation.closeWindow()],
  ];

  for (const [name, move] of moves) {
    const source: CanvasRow = { kind: "row", id: "main", version: page.key, x: 90, y: 40 };

    const note = {
      kind: "note",
      id: "note",
      x: 90,
      y: 40 + ROW_STEP,
      text: "Wait",
      rev: 1,
    } as const;

    const canvas = { items: [source, note] };
    const item = { ...episode(`fork-race-${name}`), planning: { ...page.book, canvas } };
    const store = itemStore(item.id, item);
    const view = await board(item);
    const { session } = view;
    const interactions: Interaction[] = [];

    function Probe() {
      interactions.push(useStoryInteraction());

      return null;
    }

    const fork = {
      ...version("v2", page.key),
      value: { kind: "board" as const, plan: plan("intro", "door") },
    };

    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();

    try {
      const value: Pick<Planning, "page" | "canvas"> = { page, canvas };
      const story = createElement(StoryProvider, null, createElement(Probe));

      await view.render(
        createElement(
          PlanningContext,
          // SAFETY: StoryProvider consumes only page and canvas from the controller.
          { value: value as Planning },
          story,
        ),
      );

      const created = createAlternativeRowFromCuts({
        page,
        item,
        session,
        canvas,
        selection,
        async forkRow(row, place) {
          expect(row).toEqual(source);
          started.resolve();
          await release.promise;
          const copy = { kind: "row" as const, ...place, version: fork.id };

          const planning = {
            ...page.book,
            versions: [...page.book.versions, fork],
            canvas: { items: [source, { ...note, rev: 3 }, copy] },
          };

          await store.accept(store.ticket(), { planning }, ["planning"]);

          return place;
        },
        async sendOps() {
          return true;
        },
      });

      await started.promise;
      await act(() => move(session, interactions.at(-1)!.dispatch));
      const pick = session.get("storyPick");
      release.resolve();

      expect(await created).toBe(true);
      expect(focusedRow(item.id)).toBeUndefined();
      expect(focusedCompanion(item.id)).toBeUndefined();
      expect(session.get("storyJump")).toBeUndefined();
      expect(session.get("storyPick")).toBe(pick);
    } finally {
      release.resolve();
      forgetFocusedRow(item.id);
      await view.unmount();
    }
  }
});

test("neighbor displacement during a fork does not leave an undo step over the new row", async () => {
  const { createAlternativeRowFromCuts } = await alternative();
  const { EditorSession } = await import("../web/src/lib/editor-session.ts");
  const { itemStore } = await import("../web/src/lib/item-store.ts");

  const { forgetFocusedRow } = await import("../web/src/components/editor/story-viewport.ts");
  const { board: historyBoard } = await import("./canvasHistorySupport.ts");

  const session = new EditorSession();
  const source: CanvasRow = { kind: "row", id: "main", version: page.key, x: 90, y: 40 };

  const note = {
    kind: "note",
    id: "note",
    x: 90,
    y: 40 + ROW_STEP,
    text: "Wait",
    rev: 1,
  } as const;

  const canvas = { items: [source, note] };
  const item = { ...episode("fork-undo"), planning: { ...page.book, canvas } };
  const store = itemStore(item.id, item);

  const fork = {
    ...version("v2", page.key),
    value: { kind: "board" as const, plan: plan("intro", "door") },
  };

  let history: ReturnType<typeof historyBoard> | undefined;

  try {
    const created = await createAlternativeRowFromCuts({
      page,
      item,
      session,
      canvas,
      selection,
      async forkRow(row, place) {
        expect(row).toEqual(source);

        const copy = { kind: "row" as const, ...place, version: fork.id };

        const planning = {
          ...page.book,
          versions: [...page.book.versions, fork],
          canvas: { items: [source, note, copy] },
        };

        await store.accept(store.ticket(), { planning }, ["planning"]);
        history = historyBoard([source, note, copy]);

        return place;
      },
      sendOps: (ops, before, options) => {
        if (history === undefined) throw new Error("The fork did not land.");

        return history.history.commit(ops, { ...(before !== undefined && { before }), ...options });
      },
    });

    expect(created).toBe(true);

    if (history === undefined) throw new Error("The fork created no board.");

    await history.transactions.wait();
    expect(history.requests).toEqual([
      [
        {
          op: "move",
          id: "note",
          x: 90,
          y: 40 + 2 * ROW_STEP,
          expected: { rev: 1 },
        },
      ],
    ]);
    expect(history.store.get().undo).toEqual([]);
    expect(history.item("note")).toMatchObject({ x: 90, y: 40 + 2 * ROW_STEP });
  } finally {
    forgetFocusedRow(item.id);
  }
});

test("a rejected temporary row fork leaves the canvas and editor alone", async () => {
  const { createAlternativeRowFromCuts } = await alternative();
  const { EditorSession } = await import("../web/src/lib/editor-session.ts");
  const { focusedRow } = await import("../web/src/components/editor/story-viewport.ts");
  const session = new EditorSession();
  const item = episode("declined");
  const sendOps = mock(async () => true);
  const forkRow = mock(async (_row: CanvasRow, _place: RowPlace) => undefined);
  session.follow({ id: "plan", index: 0, version: "v1" });
  expect(
    await createAlternativeRowFromCuts({
      page,
      selection,
      session,
      item,
      canvas: { items: [] },
      forkRow,
      sendOps,
    }),
  ).toBe(false);
  expect(forkRow).toHaveBeenCalledWith(
    { kind: "row", id: "v1", version: "v1", x: 0, y: -ROW_STEP },
    expect.objectContaining({ x: 0, y: 0 }),
  );
  expect(sendOps).not.toHaveBeenCalled();
  expect(focusedRow(item.id)).toBeUndefined();
  expect(session.get("storyJump")).toBeUndefined();
  expect(session.get("storyPick")?.version).toBe("v1");
});

function elements(root: FakeElement): FakeElement[] {
  return root.children.flatMap((node) => [node, ...elements(node)]);
}

test("the selection bar and its menu offer a fork for cuts but not notes or whole rows", async () => {
  const { storyMachine } = await import("../web/src/lib/story-machine.ts");
  const { SelectionBar } = await import("../web/src/components/editor/selection-bar.tsx");
  const { PlanningContext } = await import("../web/src/components/editor/planning-context.ts");

  const { usePlanningController } =
    await import("../web/src/components/editor/planning-controller.tsx");

  const menus = await import("../web/src/components/editor/planning-version-menu.tsx");
  using menu = spyOn(menus, "CanvasMenuContent");
  menu.mockImplementation(({ children }) => createElement("section", { role: "menu" }, children));
  const item = { ...episode("bar"), planning: page.book };
  const view = await board(item);
  const actor = createActor(storyMachine).start();
  const forkRow = mock(async () => undefined);

  function Bar() {
    const planning = usePlanningController({
      item,
      page,
      onRun: () => {},
      agent: "claude",
      settings: {},
      busy: false,
    });

    return createElement(
      PlanningContext,
      { value: { ...planning, forkRow } },
      createElement(SelectionBar, {
        state: actor.getSnapshot(),
        dispatch: actor.send,
        blocked: false,
      }),
    );
  }

  try {
    actor.send({ type: "select", target: selection });
    await view.render(createElement(Bar));
    const host = main.document.body.children.at(-1)!;

    const actions = () =>
      elements(host).filter((node) => node.textContent === "Try another version");

    const button = actions().find((node) => node.localName === "button");
    expect(button).toBeDefined();
    expect(actions().some((node) => node.getAttribute("role") === "menuitem")).toBe(true);
    const event = new Event("click", { bubbles: true });
    Object.defineProperty(event, "target", { value: button });
    await act(async () => {
      host.dispatchEvent(event);
    });
    expect(forkRow).toHaveBeenCalledTimes(1);

    for (const id of ["note", "main"]) {
      actor.send({ type: "select", items: [id] });
      await view.render(createElement(Bar));
      expect(actions()).toHaveLength(0);
    }
  } finally {
    actor.stop();
    await view.unmount();
  }
});
