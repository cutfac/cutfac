import { expect, spyOn, test } from "bun:test";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";

import type { Planning, PlanningChange } from "../src/core/planning.ts";
import { canvasOf, ROW_STEP, type CanvasOp, type CanvasRow } from "../src/core/planningCanvas.ts";
import type { Concept, Shot } from "../src/core/storyboard.ts";
import type { ItemDetail } from "../web/src/api.ts";
import type { usePlanningController } from "../web/src/components/editor/planning-controller.tsx";
import { installFakeWindow, main } from "./canvasWindowDom.ts";
import { page, version } from "./canvasWindowPlanning.ts";
import { plan } from "./cutFixtures.ts";
import { episode } from "./editorTabsSupport.ts";

installFakeWindow();

const top: CanvasRow = { id: "top", kind: "row", version: "v1", x: 0, y: 0 };

const bottom: CanvasRow = { id: "bottom", kind: "row", version: "v2", x: 0, y: ROW_STEP };

const active = plan("door", "exit");

const sibling = { ...plan("door"), shots: [{ ...plan("door").shots[0]!, visual: "Other door" }] };

const boardVersion = (id: string, value: Concept, parent?: string) => ({
  ...version(id, parent),
  value: { kind: "board" as const, plan: value },
});

const versions = [boardVersion("v1", active), boardVersion("v2", sibling)];

const v1 = versions[0]!;

const canvas = { items: [bottom, top] };

const book: Planning = { ...page.book, versions, canvas };

const shown = { ...page, book, plan: active, version: v1 };

const a = { rowId: "top", versionId: "v1", number: 1 };

const b = { rowId: "bottom", versionId: "v2", number: 1 };

const cuts = [b, { ...a, number: 2 }, a];

const reorder = (shot: Shot): Shot => ({
  purpose: shot.purpose,
  line: shot.line,
  visual: shot.visual,
  sketch: shot.sketch,
  seconds: shot.seconds,
  ...(shot.id !== undefined && { id: shot.id }),
});

const rawActive = { ...active, shots: active.shots.map(reorder) };

const rawSibling = { ...sibling, shots: sibling.shots.map(reorder) };

const rawVersions = [boardVersion("v1", rawActive), boardVersion("v2", rawSibling)];

const rawBook = { ...page.book, versions: rawVersions, canvas };

const rawShown = { ...page, book: rawBook, plan: rawActive, version: rawVersions[0]! };

type Controller = ReturnType<typeof usePlanningController>;

async function mount(item: ItemDetail, shownPage: typeof shown) {
  const controller = await import("../web/src/components/editor/planning-controller.tsx");
  const { EditorContext } = await import("../web/src/lib/editor-context.ts");
  const { EditorSession } = await import("../web/src/lib/editor-session.ts");
  const session = new EditorSession();
  session.rememberItem(item);
  const seen: Controller[] = [];

  const probe = {
    page: shownPage,
    agent: "claude" as const,
    onRun: () => {},
    settings: {},
    busy: false,
  };

  function Harness() {
    seen.push(controller.usePlanningController({ ...probe, item }));

    return null;
  }

  const host = main.document.body.appendChild(main.document.createElement("div"));
  const container: Pick<Element, "nodeType"> = host;
  // SAFETY: React only uses the node methods the fake DOM implements.
  const root = createRoot(container as Element);

  await act(async () => {
    root.render(createElement(EditorContext, { value: session }, createElement(Harness)));
  });

  return {
    session,
    latest: () => seen.at(-1)!,
    async dispose() {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

test("a retried mix reuses its retained ID after an unconfirmed reload and recovers its duplicate shot IDs", async () => {
  using errors = spyOn(toast, "error").mockReturnValue("");
  void errors;
  const { createMixedRowFromCuts } = await import("../web/src/components/editor/mix-row.ts");
  const { api } = await import("../web/src/api.ts");

  const { focusedRow, forgetFocusedRow } =
    await import("../web/src/components/editor/story-viewport.ts");

  const item = { ...episode("mix-retry-actual"), planning: book };
  const changes: PlanningChange[] = [];
  let committed: { planning: Planning; revision: string } | undefined;

  using save = spyOn(api, "changePlanning").mockImplementation(async (_id, change) => {
    changes.push(change);

    if (change.kind !== "fork" || !change.row || change.value.kind !== "board")
      throw new Error("Expected a placed board fork");

    if (committed !== undefined) return committed;
    const added = boardVersion(`mixed-${changes.length}`, change.value.plan, change.base);
    const row = { ...change.row, kind: "row" as const, version: added.id };

    committed = {
      planning: {
        ...book,
        versions: [...versions, added],
        canvas: { items: [...canvas.items, row] },
      },
      revision: "rev-committed",
    };

    throw new Error("response lost after commit");
  });

  using read = spyOn(api, "item").mockImplementation(async () => ({
    ...item,
    planning: book,
    revisions: { ...item.revisions, planning: "rev-old" },
  }));

  const view = await mount(item, rawShown);

  const attempt = (boardPage: typeof shown) =>
    createMixedRowFromCuts({
      page: boardPage,
      cuts,
      canvas,
      item,
      session: view.session,
      titleSuffix: "Mix",
      forkPrepared: view.latest().forkPrepared,
      sendOps: async () => true,
    });

  try {
    await act(async () => expect(await attempt(rawShown)).toBeFalse());
    expect(changes).toHaveLength(1);

    const rowId = changes[0]?.kind === "fork" ? changes[0].row?.id : undefined;

    expect(rowId).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(1);

    await act(async () => expect(await attempt(shown)).toBeTrue());
    expect(save).toHaveBeenCalledTimes(2);
    expect(changes).toHaveLength(2);
    expect(changes[1]?.kind === "fork" ? changes[1].row?.id : undefined).toBe(rowId);

    const landed = committed?.planning.versions.find(
      (entry) => entry.id !== "v1" && entry.id !== "v2",
    );

    const ids =
      landed?.value.kind === "board" ? landed.value.plan.shots.map((shot) => shot.id) : [];

    expect(ids).toEqual(["door", expect.any(String), "exit"]);
    expect(ids[1]?.startsWith("mix-")).toBeTrue();
    expect(new Set(ids).size).toBe(3);
    expect(view.session.get("storyJump")).toMatchObject({
      version: landed?.id,
      target: { selected: [1, 2, 3], shotIds: ids },
    });
    expect(focusedRow(item.id)).toBe(`row:${rowId}`);
  } finally {
    forgetFocusedRow(item.id);
    await view.dispose();
  }
});

test("recovering a committed mix displaces an overlapped neighbor without another fork or undo step", async () => {
  using errors = spyOn(toast, "error").mockReturnValue("");
  void errors;
  const { createMixedRowFromCuts } = await import("../web/src/components/editor/mix-row.ts");
  const { api } = await import("../web/src/api.ts");
  const { itemStore } = await import("../web/src/lib/item-store.ts");

  const { focusedRow, forgetFocusedRow } =
    await import("../web/src/components/editor/story-viewport.ts");

  const note = { kind: "note" as const, id: "inside", x: 0, y: 2 * ROW_STEP, text: "Wait", rev: 7 };
  const noteCanvas = { items: [bottom, top, note] };
  const noteBook: Planning = { ...book, canvas: noteCanvas };
  const notePage = { ...shown, book: noteBook };
  const item = { ...episode("mix-retry-overlap"), planning: noteBook };
  const changes: PlanningChange[] = [];
  let committed: { planning: Planning; revision: string } | undefined;
  let reveal = false;

  using save = spyOn(api, "changePlanning").mockImplementation(async (_id, change) => {
    changes.push(change);

    if (change.kind !== "fork" || !change.row || change.value.kind !== "board")
      throw new Error("Expected a placed board fork");

    if (committed !== undefined) return committed;
    const added = boardVersion(`mixed-${changes.length}`, change.value.plan, change.base);
    const row = { ...change.row, kind: "row" as const, version: added.id };

    committed = {
      planning: {
        ...noteBook,
        versions: [...versions, added],
        canvas: { items: [...noteCanvas.items, row] },
      },
      revision: "rev-committed",
    };

    throw new Error("response lost after commit");
  });

  using read = spyOn(api, "item").mockImplementation(async () =>
    reveal && committed !== undefined
      ? {
          ...item,
          planning: committed.planning,
          revisions: { ...item.revisions, planning: committed.revision },
        }
      : { ...item, planning: noteBook, revisions: { ...item.revisions, planning: "rev-old" } },
  );

  const view = await mount(item, notePage);

  try {
    await act(async () => {
      expect(
        await createMixedRowFromCuts({
          page: notePage,
          cuts,
          canvas: noteCanvas,
          item,
          session: view.session,
          titleSuffix: "Mix",
          forkPrepared: view.latest().forkPrepared,
          sendOps: async () => true,
        }),
      ).toBeFalse();
    });
    expect(changes).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(1);

    const rowId = changes[0]?.kind === "fork" ? changes[0].row?.id : undefined;

    expect(rowId).toBeTruthy();
    reveal = true;
    const store = itemStore(item.id, item);

    await act(async () => {
      await store.refresh();
    });

    const refreshedCanvas = canvasOf(committed!.planning);
    const refreshedPage = { ...shown, book: committed!.planning, plan: active, version: v1 };
    const sent: CanvasOp[] = [];
    const records: Array<boolean | undefined> = [];

    await act(async () => {
      expect(
        await createMixedRowFromCuts({
          page: refreshedPage,
          cuts,
          canvas: refreshedCanvas,
          item,
          session: view.session,
          titleSuffix: "Mix",
          forkPrepared: view.latest().forkPrepared,
          async sendOps(ops, _latest, options) {
            sent.push(...ops);
            records.push(options?.record);

            return true;
          },
        }),
      ).toBeTrue();
    });

    expect(changes).toHaveLength(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(committed?.planning.versions).toHaveLength(3);
    expect(sent).toEqual([
      { op: "move", id: "inside", x: 0, y: 3 * ROW_STEP, expected: { rev: 7 } },
    ]);
    expect(records).toEqual([false]);
    expect(focusedRow(item.id)).toBe(`row:${rowId}`);
  } finally {
    forgetFocusedRow(item.id);
    await view.dispose();
  }
});

test("a 409 retry of a duplicate refuses a changed source plan instead of rebuilding it", async () => {
  using errors = spyOn(toast, "error").mockReturnValue("");
  const { api } = await import("../web/src/api.ts");
  const { StaleRevisionError } = await import("../web/src/api/client.ts");

  const { focusedRow, forgetFocusedRow } =
    await import("../web/src/components/editor/story-viewport.ts");

  const { messages } = await import("../web/src/i18n/index.ts");
  const item = { ...episode("dup-stale-source"), planning: book };
  const changedPlan = { ...sibling, title: "Changed source" };

  const changedBook: Planning = {
    ...book,
    drafts: [{ base: "v2", token: "t-draft", value: { kind: "board", plan: changedPlan } }],
  };

  const changedItem = {
    ...item,
    planning: changedBook,
    revisions: { ...item.revisions, planning: "rev-changed" },
  };

  using save = spyOn(api, "changePlanning").mockRejectedValue(
    new StaleRevisionError({ part: "planning", current: "fresh", message: "stale" }),
  );

  using read = spyOn(api, "item").mockResolvedValue(changedItem);
  const view = await mount(item, shown);

  try {
    await act(async () => {
      expect(
        await view.latest().forkRow(bottom, { id: "dup-place", x: 0, y: 3 * ROW_STEP }),
      ).toBeUndefined();
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalled();
    expect(errors).toHaveBeenCalledWith(messages().item.staleWrite, expect.anything());
    expect(focusedRow(item.id)).toBeUndefined();
    expect(view.session.get("storyJump")).toBeUndefined();
  } finally {
    forgetFocusedRow(item.id);
    await view.dispose();
  }
});
