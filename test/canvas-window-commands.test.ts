import { expect, spyOn, test } from "bun:test";

import { act, createElement } from "react";

import type { ItemDetail } from "../web/src/api.ts";
import type { CanvasDetach } from "../web/src/components/editor/canvas-window.tsx";
import type { CreativePage } from "../web/src/components/editor/creative-page.ts";
import type { usePlanningController } from "../web/src/components/editor/planning-controller.tsx";
import type { EditCommand } from "../web/src/lib/edit-commands.ts";
import type { EditorSession } from "../web/src/lib/editor-session.ts";
import type { StoryPick } from "../web/src/lib/storyboard.ts";
import { note } from "./canvasHistorySupport.ts";
import { board, main, installFakeWindow } from "./canvasWindowDom.ts";
import { savedCanvas, videoBesideCanvasWindow } from "./canvasWindowEditor.ts";
import {
  beside,
  filmRow,
  heldFilmRow,
  item,
  live,
  noLocks,
  noop,
  replanned,
} from "./canvasWindowFilmRow.ts";
import { editors, itemWith, page, savedAt, settle } from "./canvasWindowPlanning.ts";

installFakeWindow();

type Planner = ReturnType<typeof usePlanningController>;

/**
 * New row from the video beside the editor's own planning canvas, docked on an implicit pick.
 * `planners` collects the planning controller of the page the canvas shows.
 */
async function canvasFilmRow(planners?: Planner[]) {
  const { useDeriveFilmRow } = await import("../web/src/components/editor/film-row-button.tsx");
  const { useStoryPage } = await import("../web/src/components/editor/creative-page.ts");
  const { useEditorSession } = await import("../web/src/lib/editor-session.ts");

  const { usePlanningController: planning } =
    await import("../web/src/components/editor/planning-controller.tsx");

  const rows: Array<ReturnType<typeof useDeriveFilmRow>> = [];

  function Probe({ data }: { data: ItemDetail }) {
    const shown = useStoryPage(data, useEditorSession().getRun());
    rows.push(useDeriveFilmRow(data, { live }));

    return planners && shown ? createElement(Planning, { shown, data }) : null;
  }

  function Planning({ shown, data }: { shown: CreativePage; data: ItemDetail }) {
    const options = { onRun: noop, agent: "claude" as const, settings: {} };
    planners?.push(planning({ ...options, page: shown, item: data, busy: false }));

    return null;
  }

  const opened = await editors(replanned, (data) => createElement(Probe, { data }));

  return { ...opened, latest: () => rows.at(-1)!, canvas: opened.latest };
}

/** New row from the video in the editor beside the canvas window. */
async function editorFilmRow() {
  const opened = await heldFilmRow((reveal) => filmRow(beside(reveal)));
  act(() => opened.session.set("storyPick", { id: "plan", index: 0, version: "v1" }));

  return opened;
}

test("New row from the video in the editor shows the new row in the canvas window", async () => {
  const { session, derive, reveals, close } = await editorFilmRow();

  try {
    await derive();
    expect(session.get("storyPick")).toEqual({ id: "made", index: 0, version: "film" });
    expect(reveals()).toBe(1);
  } finally {
    await close();
  }
});

test("New row from the video keeps a page picked, or a canvas window closed, while it worked", async () => {
  const { focusedRow } = await import("../web/src/components/editor/story-viewport.ts");
  const { session, derive, reveals, close } = await editorFilmRow();
  const other: StoryPick = { id: "plan", index: 0, version: "v1" };

  try {
    await derive(() => act(() => session.set("storyPick", other)));
    expect(session.get("storyPick")).toBe(other);
    expect(focusedRow(item.id)).toBeUndefined();

    await derive(() => act(() => session.set("storyPick", null)));
    expect(session.get("storyPick")).toBeNull();
    expect(reveals()).toBe(0);
  } finally {
    await close();
  }
});

test("New row started on the docked canvas shows its row once the canvas has its own window", async () => {
  const { focusedRow } = await import("../web/src/components/editor/story-viewport.ts");
  const { session, canvas, derive, close } = await heldFilmRow(() => canvasFilmRow());

  try {
    expect(canvas().canvasPage?.version?.id).toBe("v2");
    await derive(() => act(() => canvas().detach.open()));
    expect(session.get("storyPick")).toEqual({ id: "made", index: 0, version: "film" });
    expect(focusedRow(item.id)).toBeDefined();
  } finally {
    await close();
  }
});

/** Renames the row of the page `planners` last showed, as its title field does. */
function renameRow(planners: readonly Planner[]) {
  const { page: shown, change } = planners.at(-1)!;

  if (shown.kind === "board") change({ kind: "board", plan: { ...shown.plan, title: "Doorway" } });
}

type Meanwhile = (session: EditorSession, planners: readonly Planner[]) => void;

test("New row still frames its row whether the rename happens before or after detaching", async () => {
  const { api } = await import("../web/src/api.ts");
  const { focusedRow } = await import("../web/src/components/editor/story-viewport.ts");
  const { itemStore } = await import("../web/src/lib/item-store.ts");

  const drafts = spyOn(api, "changePlanning").mockImplementation(async () => ({
    planning: itemStore(item.id).data!.planning!,
    revision: "renamed",
  }));

  try {
    for (const detachFirst of [false, true]) {
      const planners: Planner[] = [];
      const { session, canvas, derive, close } = await heldFilmRow(() => canvasFilmRow(planners));

      try {
        await derive(async () => {
          if (detachFirst) await act(() => canvas().detach.open());
          await act(() => renameRow(planners));
          expect(session.get("storyPick")?.version).toBe("v2");

          if (!detachFirst) await act(() => canvas().detach.open());
        });
        expect(main.popups.at(-1)?.closed).toBe(false);
        expect(session.get("storyPick")?.version).toBe("film");
        expect(canvas().canvasPage?.key).toBe("film");
        expect(focusedRow(item.id)).toBeDefined();
      } finally {
        await close();
      }
    }
  } finally {
    drafts.mockRestore();
  }
});

test("New row started docked does not reopen a canvas detached and closed during the save", async () => {
  const { focusedRow } = await import("../web/src/components/editor/story-viewport.ts");
  const { session, canvas, derive, close } = await heldFilmRow(() => canvasFilmRow());

  try {
    await derive(async () => {
      await act(() => canvas().detach.open());
      await act(() => main.popups.at(-1)!.close());
      expect(canvas().canvasPage).toBeUndefined();
    });
    expect(session.get("storyPick")).toBeNull();
    expect(focusedRow(item.id)).toBeUndefined();
  } finally {
    await close();
  }
});

test("New row on a docked canvas opens its row even after the page changed while it saved, as renaming the active row does", async () => {
  const { api } = await import("../web/src/api.ts");
  const { focusedRow } = await import("../web/src/components/editor/story-viewport.ts");

  const drafts = spyOn(api, "changePlanning").mockResolvedValue({
    planning: replanned.planning!,
    revision: "saved",
  });

  const changes = {
    renamed: (_, planners) => renameRow(planners),
    picked: (session) => session.set("storyPick", { id: "plan", index: 0, version: "v1" }),
    closed: (session) => session.set("storyPick", null),
  } satisfies Record<string, Meanwhile>;

  const landed = [];

  try {
    for (const [change, meanwhile] of Object.entries(changes)) {
      const planners: Planner[] = [];
      const { session, derive, close } = await heldFilmRow(() => canvasFilmRow(planners));
      let during: StoryPick | null | undefined;

      try {
        await derive(() =>
          act(() => {
            meanwhile(session, planners);
            during = session.get("storyPick");
          }),
        );

        const after = session.get("storyPick");
        landed.push({ change, during, after, focused: focusedRow(item.id) !== undefined });
      } finally {
        await close();
      }
    }
  } finally {
    drafts.mockRestore();
  }

  const opened = { after: { id: "made", index: 0, version: "film" }, focused: true };

  expect(landed).toEqual([
    { ...opened, change: "renamed", during: { id: "later", index: 0, version: "v2" } },
    { ...opened, change: "picked", during: { id: "plan", index: 0, version: "v1" } },
    { ...opened, change: "closed", during: null },
  ]);
});

test("Undo from the desktop menu undoes typing in the canvas window, and never the video", async () => {
  const { installEditCommands, onEditCommand } = await import("../web/src/lib/edit-commands.ts");
  const { useItemCanvas } = await import("../web/src/components/editor/item-canvas.ts");
  const { useEditorSession } = await import("../web/src/lib/editor-session.ts");
  const { session, render, unmount } = await board(item);
  const menus: Array<(command: EditCommand) => void> = [];
  const videoUndo: EditCommand[] = [];
  const seen: Array<ReturnType<typeof useItemCanvas>> = [];

  const uninstall = installEditCommands({
    onEditCommand: (listener) => {
      menus.push(listener);

      return () => {};
    },
  });

  const menu = (command: EditCommand) => menus[0]!(command);

  const stop = onEditCommand((command) => videoUndo.push(command));

  function Probe() {
    seen.push(useItemCanvas(item, useEditorSession().getRun(), noLocks));

    return null;
  }

  try {
    session.set("storyPick", { id: "plan", index: 0, version: "v1" });
    await render(createElement(Probe));
    await act(() => seen.at(-1)!.detach.open());
    const canvas = main.popups.at(-1)!.document;
    canvas.focused = true;
    canvas.activeElement = canvas.createElement("textarea");
    menu("undo");
    expect(canvas.commands).toEqual(["undo"]);

    canvas.activeElement = canvas.createElement("div");
    menu("redo");
    expect(canvas.commands).toEqual(["undo"]);
    expect(videoUndo).toEqual([]);

    canvas.focused = false;
    menu("undo");
    expect(videoUndo).toEqual(["undo"]);

    await act(() => seen.at(-1)!.detach.dock());
    menu("undo");
    expect(videoUndo).toEqual(["undo", "undo"]);
  } finally {
    stop();
    uninstall();
    await unmount();
  }
});

test("with the canvas in its own window, the editor offers no planning canvas button", async () => {
  const { PlanningEntryButton } = await import("../web/src/components/editor/planning-entry.tsx");
  const { CanvasDetachContext } = await import("../web/src/components/editor/canvas-window.tsx");
  const { render, unmount } = await board(item);
  const docked = { ...beside(noop), detached: false, isDetached: () => false };

  const entry = (detach: CanvasDetach) =>
    render(
      createElement(
        CanvasDetachContext,
        { value: detach },
        createElement(PlanningEntryButton, { item }),
      ),
    );

  try {
    await entry(docked);
    expect(main.document.body.textContent).not.toBe("");

    await entry(beside(noop));
    expect(main.document.body.textContent).toBe("");
  } finally {
    await unmount();
  }
});

test("in its own window the canvas saves, and an agent's result arrives, in the editor too, where video Undo and Restore still work", async () => {
  const added = { ...note("added"), rev: 3 };
  const agent = { ...note("agent"), rev: 4 };

  const planned: ItemDetail = {
    ...itemWith([page.feedback], savedAt(2)),
    id: "shared video",
    history: {
      cursor: 1,
      entries: [
        {
          id: "rename",
          at: page.feedback.at,
          kind: "details",
          before: { title: "Earlier" },
          after: { title: "video" },
        },
      ],
      versions: [],
      heads: {},
    },
  };

  const video = await videoBesideCanvasWindow(planned, savedAt(3, [added]));
  const shown = () => video.latest().shown?.planning?.revision;
  const onCanvas = (id: string) => video.canvas().canvas.items.some((entry) => entry.id === id);

  try {
    await video.undo();
    await video.restore();
    const pressed = video.reached();

    await act(() => video.canvas().commitCanvas([{ op: "add", item: note("added") }]));
    await settle();
    const saved = { reached: video.reached(), editor: shown(), canvas: onCanvas(added.id) };

    // The run's end has the editor read the item again, as the workspace has it by then.
    video.serve({ ...planned, planning: savedAt(4, [added, agent]), updatedAt: 9 });
    await act(() => video.latest().reload());
    await settle();
    const result = { editor: shown(), canvas: onCanvas(agent.id) };

    await video.dock();
    await video.undo();

    expect({ pressed, saved, result, docked: video.reached() }).toEqual({
      pressed: ["undo", "version"],
      saved: { reached: ["undo", "version", "canvas"], editor: 3, canvas: true },
      result: { editor: 4, canvas: true },
      docked: ["undo", "version", "canvas", "undo"],
    });
  } finally {
    await video.unmount();
  }
});

test("discarding local edits after a canvas save shows the book the server has once reset or restored", async () => {
  const added = note("added");

  const shown: Array<{ editor: number | undefined; session: number | undefined; save: unknown }> =
    [];

  for (const revision of [0, 2]) {
    const start = { ...itemWith([page.feedback], savedAt(7)), id: `discarded at ${revision}` };
    const saved = await savedCanvas(start, savedAt(8, [{ ...added, rev: 8 }]));

    try {
      await saved.add(added);
      expect(saved.latest().shown?.planning?.revision).toBe(8);

      saved.serve({ ...start, planning: savedAt(revision) });
      await act(() => saved.canvas().writer.refresh());
      await settle();

      shown.push({
        editor: saved.latest().shown?.planning?.revision,
        session: saved.session.item?.planning?.revision,
        save: saved.canvas().save,
      });
    } finally {
      await saved.unmount();
    }
  }

  expect(shown).toEqual([
    { editor: 0, session: 0, save: "idle" },
    { editor: 2, session: 2, save: "idle" },
  ]);
});
