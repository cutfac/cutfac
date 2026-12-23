import { expect, mock, spyOn, test } from "bun:test";

import { Option } from "effect";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { createActor } from "xstate";

import { cutPosition, rowSize } from "../src/core/canvasLayout.ts";
import { DUPLICATE_GAP } from "../src/core/canvasPlace.ts";
import type { PlanningChange } from "../src/core/planning.ts";
import { ROW_STEP, type CanvasOp, type CanvasRow } from "../src/core/planningCanvas.ts";
import type { Concept, Shot } from "../src/core/storyboard.ts";
import type { PreparedFork } from "../web/src/components/editor/planning-controller.tsx";
import { storyMachine } from "../web/src/lib/story-machine.ts";
import { installFakeWindow, main } from "./canvasWindowDom.ts";
import { page, version } from "./canvasWindowPlanning.ts";
import { plan } from "./cutFixtures.ts";
import { episode } from "./editorTabsSupport.ts";

installFakeWindow();

const mix = () => import("../web/src/components/editor/mix-row.ts");

const loadCore = () =>
  Promise.all([
    import("../web/src/lib/editor-session.ts"),
    import("../web/src/lib/item-store.ts"),
    import("../web/src/components/editor/story-viewport.ts"),
  ]);

const top: CanvasRow = { id: "top", kind: "row", version: "v1", x: 0, y: 0 };

const bottom: CanvasRow = { id: "bottom", kind: "row", version: "v2", x: 0, y: ROW_STEP };

const active = plan("door", "exit");

const sibling = { ...plan("door"), shots: [{ ...plan("door").shots[0]!, visual: "Other door" }] };

const boardVersion = (id: string, value: Concept) => ({
  ...version(id),
  value: { kind: "board" as const, plan: value },
});

const versions = [boardVersion("v1", active), boardVersion("v2", sibling)];

const v1 = versions[0]!;

const canvas = { items: [bottom, top] };

const book = { ...page.book, versions, canvas };

const shown = { ...page, book, plan: active, version: v1 };

const a = { rowId: "top", versionId: "v1", number: 1 };

const b = { rowId: "bottom", versionId: "v2", number: 1 };

const cuts = [b, { ...a, number: 2 }, a];

const br = { ...b, shotId: "door" };

const ar = { ...a, shotId: "door" };

const exit = { ...a, number: 2, shotId: "exit" };

const cutsOf = (...shots: Shot[]) => shots.map((shot) => ({ shot }));

const rowIdOf = (change: PlanningChange | undefined) =>
  change?.kind === "fork" ? change.row?.id : undefined;

const artSrc = `history/compositions/assets/${"a".repeat(64)}.png`;

const layers = (count: number, offset: number) =>
  Array.from({ length: count }, (_, i) => {
    const id = `l${offset + i}`;
    const src = `history/compositions/assets/${(offset + i).toString(16).padStart(64, "0")}.png`;

    return { kind: "image" as const, id, x: 0, y: 0, width: 10, height: 10, src };
  });

const paintedShot = (width: number, height: number): Shot => ({
  ...plan("door").shots[0]!,
  frame: {
    width,
    height,
    background: "#000000",
    layers: [{ kind: "image", id: "layer", x: 0, y: 0, width: 10, height: 10, src: artSrc }],
  },
});

test("mix order follows cut identity then row position, breaking ties by canvas order", async () => {
  const { distinctRowCount, orderCrossRowCuts, canCombineCrossRowCuts } = await mix();

  const rows = {
    items: [bottom, top, { ...bottom, id: "left", x: -100 }, { ...bottom, id: "tied" }],
  };

  const ordered = orderCrossRowCuts(
    [
      { ...b, rowId: "tied" },
      { ...b, rowId: "left" },
      ...cuts,
      exit,
      { ...a, shotId: "removed" },
      { ...b, rowId: "gone" },
    ],
    rows,
    book,
    shown,
  ).map((cut) => [cut.rowId, cut.number]);

  const expected = ordered.map(([row, number]) => `${row}:${number}`).join(",");
  expect(expected).toBe("top:1,left:1,bottom:1,tied:1,top:2");
  const exitOnly = orderCrossRowCuts([{ ...a, number: 1, shotId: "exit" }], rows, book, shown);
  expect(exitOnly.map((cut) => [cut.number, cut.shotId])).toEqual([[2, "exit"]]);
  expect(distinctRowCount(cuts)).toBe(2);
  const input = { page: shown, items: [], ends: [], cuts };
  expect(canCombineCrossRowCuts(input)).toBeTrue();
  expect(canCombineCrossRowCuts({ ...input, cuts: [] })).toBeFalse();
  expect(canCombineCrossRowCuts({ ...input, cuts: cuts.slice(1) })).toBeFalse();
  expect(canCombineCrossRowCuts({ ...input, page: { kind: "blank" } })).toBeFalse();
  expect(canCombineCrossRowCuts({ ...input, items: ["note"] })).toBeFalse();
  expect(canCombineCrossRowCuts({ ...input, ends: [1] })).toBeFalse();
});

test("crossRowSelection and toggleCrossRowCut report Option values and resolve shot IDs", async () => {
  const { crossRowSelection, toggleCrossRowCut } = await mix();
  const picked = { target: undefined, items: [], cuts: [br] };
  expect(crossRowSelection([], canvas, shown)).toEqual(Option.none());
  expect(crossRowSelection([b], canvas, shown)).toEqual(Option.some(picked));
  expect(crossRowSelection([{ ...a, shotId: "door" }, exit], canvas, shown)).toEqual(
    Option.some({ target: { selected: [1, 2], shotIds: ["door", "exit"] }, items: [] }),
  );

  const initial = { cuts: [], target: undefined, items: [] };
  const first = Option.getOrThrow(toggleCrossRowCut(initial, b, canvas, shown));
  expect(first).toEqual(picked);
  const second = Option.getOrThrow(toggleCrossRowCut(first, a, canvas, shown));
  expect(second).toEqual({ target: undefined, items: [], cuts: [ar, br] });
  expect(Option.getOrThrow(toggleCrossRowCut(second, a, canvas, shown))).toEqual(picked);
  expect(
    toggleCrossRowCut(initial, { rowId: "gone", versionId: "v2", number: 1 }, canvas, shown),
  ).toEqual(Option.none());
});

test("a marquee alone takes multi-row cuts, while Shift extends an existing pick into a new row", async () => {
  const { marqueeCrossRowCuts, mixControls } = await mix();
  const topArea = { ...cutPosition(0), width: 1, height: 1 };
  const bothArea = { ...topArea, height: ROW_STEP + 1 };
  const bottomArea = { ...topArea, y: topArea.y + ROW_STEP };

  expect(marqueeCrossRowCuts(topArea, canvas, book, shown)).toEqual([]);
  const both = marqueeCrossRowCuts(bothArea, canvas, book, shown);
  const bothKeys = new Set(both.map((cut) => `${cut.rowId}:${cut.number}`));
  expect(bothKeys).toEqual(new Set(["bottom:1", "top:1"]));
  expect(marqueeCrossRowCuts(bottomArea, canvas, book, shown, [ar])).toEqual([ar, br]);
  expect(marqueeCrossRowCuts(topArea, canvas, book, shown, [ar])).toEqual([]);
  expect(marqueeCrossRowCuts(bottomArea, canvas, book, shown, [br])).toEqual([]);
  const actor = createActor(storyMachine).start();
  const controls = () => mixControls(shown, canvas, actor.getSnapshot(), actor.send);

  const keys = () =>
    actor.getSnapshot().context.cuts.map((cut) => `${cut.rowId}:${cut.number}:${cut.shotId ?? ""}`);

  try {
    actor.send({ type: "select", target: { selected: [2] } });
    expect(controls().marquee(bottomArea)).toBeFalse();
    expect(controls().marquee(bottomArea, true)).toBeTrue();
    expect(keys()).toEqual(["top:2:exit", "bottom:1:door"]);

    actor.send({ type: "select", cuts: [br] });
    expect(controls().marquee(bottomArea, true)).toBeFalse();
    expect(controls().marquee(topArea, true)).toBeTrue();
    expect(new Set(keys())).toEqual(new Set(["bottom:1:door", "top:1:door"]));
    actor.send({ type: "cancel" });
  } finally {
    actor.stop();
  }
});

test("incompatible artwork sizes or more than 128 assets refuse with localized errors", async () => {
  const { artworkIssue, createMixedRowFromCuts, hasIncompatibleArtwork } = await mix();
  const { currentLocale, setLocale } = await import("../web/src/i18n/index.ts");
  const { en } = await import("../web/src/i18n/en.tsx");
  const { EditorSession } = await import("../web/src/lib/editor-session.ts");
  using errors = spyOn(toast, "error").mockReturnValue("");
  const previous = currentLocale();
  using locale = { [Symbol.dispose]: () => setLocale(previous) };
  void locale;
  const painted = (width: number) => ({ shot: paintedShot(width, 1920) });
  expect(hasIncompatibleArtwork([{ shot: active.shots[0]! }])).toBeFalse();
  expect(hasIncompatibleArtwork([{ shot: active.shots[0]! }, painted(1080)])).toBeFalse();
  expect(hasIncompatibleArtwork([painted(1080), painted(720)])).toBeTrue();

  const assetsShot = (count: number, offset: number): Shot => ({
    ...active.shots[0]!,
    frame: { width: 1080, height: 1920, background: "#000000", layers: layers(count, offset) },
  });

  const many = [assetsShot(43, 0), assetsShot(43, 48), assetsShot(43, 96)];
  expect(artworkIssue(cutsOf(...many))).toEqual(Option.some("assets"));
  expect(artworkIssue(cutsOf(many[0]!, many[1]!, assetsShot(42, 96)))).toEqual(Option.none());

  const frames = [
    boardVersion("v1", { ...active, shots: [paintedShot(1080, 1920), active.shots[1]!] }),
    boardVersion("v2", { ...sibling, shots: [paintedShot(720, 1920)] }),
  ];

  const book2 = { ...book, versions: frames };
  const page2 = { ...shown, book: book2, plan: frames[0]!.value.plan, version: frames[0]! };
  const item = { ...episode("mix-incompatible"), planning: { ...book2, canvas } };
  const forkPrepared = mock(async () => undefined);
  const base = { page: page2, cuts: [b, a], canvas, item, session: new EditorSession() };
  const params = { ...base, titleSuffix: "Mix", forkPrepared };
  await setLocale("en");
  expect(await createMixedRowFromCuts({ ...params, sendOps: async () => true })).toBeFalse();
  expect(forkPrepared).not.toHaveBeenCalled();
  expect(errors).toHaveBeenCalledWith(en.canvasSelect.incompatibleArtwork);

  const heavy = [
    boardVersion("v1", { ...active, shots: [many[0]!, many[1]!] }),
    boardVersion("v2", { ...sibling, shots: [many[2]!] }),
  ];

  const heavyBook = { ...book, versions: heavy };
  const heavyPage = { ...shown, book: heavyBook, plan: heavy[0]!.value.plan, version: heavy[0]! };
  const noFork = mock(async () => undefined);

  await setLocale("ko");
  expect(
    await createMixedRowFromCuts({
      ...params,
      page: heavyPage,
      cuts,
      forkPrepared: noFork,
      sendOps: async () => true,
    }),
  ).toBeFalse();
  expect(noFork).not.toHaveBeenCalled();
  expect(errors).toHaveBeenCalledWith(
    "고른 컷의 아트워크 에셋이 128개를 넘어 한 줄로 합칠 수 없어요.",
  );
});

test("a mix deduplicates shot IDs, shifts neighbors without undo, and frames the lowest row", async () => {
  const { createMixedRowFromCuts } = await mix();

  const [{ EditorSession }, { itemStore }, { focusedCompanion, focusedRow, forgetFocusedRow }] =
    await loadCore();

  const p1 = plan("a", "dupe");
  const p2 = plan("dupe", "b");
  const heads = [boardVersion("m1", p1), boardVersion("m2", p2)];

  const rows: CanvasRow[] = [
    { id: "upper", kind: "row", version: "m1", x: 0, y: 40 },
    { id: "lower", kind: "row", version: "m2", x: 0, y: 480 },
  ];

  const placeY = 480 + rowSize(p2.shots.length).height + DUPLICATE_GAP;

  const note = Object.assign(
    { id: "inside", kind: "note" as const },
    { text: "inside", x: cutPosition(0).x, y: placeY, rev: 7 },
  );

  const initial = { items: [...rows, note] };
  const book3 = { ...page.book, versions: heads, canvas: initial };
  const page3 = { ...page, key: "m1", book: book3, plan: p1, version: heads[0]! };
  const item = { ...episode("mix-two"), planning: book3 };
  const store = itemStore(item.id, item);
  const session = new EditorSession();

  const mixed = [
    { rowId: "upper", versionId: "m1", number: 2 },
    { rowId: "lower", versionId: "m2", number: 1 },
    { rowId: "upper", versionId: "m1", number: 1 },
    { rowId: "lower", versionId: "m2", number: 2 },
  ];

  let fork: PreparedFork | undefined;

  const sent: CanvasOp[] = [];
  const records: Array<boolean | undefined> = [];

  const input = { page: page3, cuts: mixed, canvas: initial, item, session };

  const created = await createMixedRowFromCuts({
    ...input,
    titleSuffix: "Mix",
    async forkPrepared(_key, prepare) {
      const prepared = Option.getOrThrow(prepare(book3, "mixed-row"));
      const added = boardVersion("mixed", prepared.plan);
      const copy = { ...prepared.place, kind: "row" as const, version: added.id };

      const items = [...rows, { ...note }, copy];
      const planning = { ...book3, versions: [...heads, added], canvas: { items } };

      await store.accept(store.ticket(), { planning }, ["planning"]);
      fork = { base: prepared.base, place: prepared.place, plan: prepared.plan };

      return prepared.place;
    },
    async sendOps(ops, _latest, options) {
      sent.push(...ops);
      records.push(options?.record);

      return true;
    },
  });

  expect(created).toBeTrue();
  expect(fork!.base).toBe("m2");
  expect(fork!.place).toMatchObject({ x: 0, y: placeY });
  const shots = fork!.plan.shots;
  const ids = shots.map((shot) => shot.id);
  expect(shots.map((shot) => shot.visual).join("|")).toBe("Shot a|Shot dupe|Shot dupe|Shot b");
  expect(ids).toEqual(["a", "dupe", expect.any(String), "b"]);
  expect(sent).toEqual([
    { op: "move", id: "inside", x: cutPosition(0).x, y: placeY + ROW_STEP, expected: { rev: 7 } },
  ]);
  expect(records).toEqual([false]);
  expect(focusedRow(item.id)).toBe(`row:${fork!.place.id}`);
  expect(focusedCompanion(item.id)).toBe("row:lower");
  const shotIds = shots.map((shot) => shot.id!);
  expect(session.get("storyJump")).toMatchObject({
    version: "mixed",
    target: { selected: [1, 2, 3, 4], shotIds },
  });
  expect(session.get("storyPick")?.version).toBe("mixed");
  forgetFocusedRow(item.id);
});

test("changing navigation or the version while a mix forks leaves focus, jump and pick alone", async () => {
  const { createMixedRowFromCuts } = await mix();

  const [{ EditorSession }, { itemStore }, { focusedCompanion, focusedRow, forgetFocusedRow }] =
    await loadCore();

  type Session = InstanceType<typeof EditorSession>;

  const moves: ReadonlyArray<readonly [string, (session: Session) => void]> = [
    ["cancel", (session) => session.navigation.pick()],
    ["version", (session) => session.set("storyPick", { id: "plan", index: 0, version: "v1" })],
    ["close", (session) => session.navigation.closeWindow()],
  ];

  for (const [name, move] of moves) {
    const item = { ...episode(`mix-race-${name}`), planning: book };
    const store = itemStore(item.id, item);
    const session = new EditorSession();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const input = { page: shown, item, session, canvas, cuts };

    const created = createMixedRowFromCuts({
      ...input,
      titleSuffix: "Mix",
      async forkPrepared(_key, prepare) {
        const prepared = Option.getOrThrow(prepare(book, "mixed-race"));
        started.resolve();
        await release.promise;
        const added = boardVersion("mixed-race", prepared.plan);
        const copy = { ...prepared.place, kind: "row" as const, version: added.id };

        const items = [...canvas.items, copy];
        const planning = { ...book, versions: [...versions, added], canvas: { items } };

        await store.accept(store.ticket(), { planning }, ["planning"]);

        return prepared.place;
      },
      sendOps: async () => true,
    });

    await started.promise;
    move(session);
    const pick = session.get("storyPick");
    release.resolve();
    expect(await created).toBeTrue();
    expect(focusedRow(item.id)).toBeUndefined();
    expect(focusedCompanion(item.id)).toBeUndefined();
    expect(session.get("storyJump")).toBeUndefined();
    expect(session.get("storyPick")).toEqual(pick);
    forgetFocusedRow(item.id);
  }
});

test("a recovered fork row only matches when its plan equals the prepared mix plan", async () => {
  const { api } = await import("../web/src/api.ts");
  const pc = await import("../web/src/components/editor/planning-controller.tsx");
  const { EditorContext } = await import("../web/src/lib/editor-context.ts");
  const [{ EditorSession }, , { focusedRow, forgetFocusedRow }] = await loadCore();
  const item = { ...episode("mix-recovered"), planning: book };
  const session = new EditorSession();
  session.rememberItem(item);
  const prepared = { title: "Plan · Mix", why: "Test", shots: [active.shots[0]!] };
  const changed = { ...prepared, shots: [{ ...prepared.shots[0]!, visual: "Different fork" }] };
  const other = { ...version("v-other", "v2"), value: { kind: "board" as const, plan: changed } };
  using save = spyOn(api, "changePlanning").mockRejectedValue(new Error("offline"));

  using read = spyOn(api, "item").mockImplementation(async () => {
    const id = rowIdOf(save.mock.calls[0]?.[1]) ?? "";
    const row = { id, kind: "row" as const, version: other.id, x: 0, y: 3 * ROW_STEP };

    const items = [...canvas.items, row];
    const planning = { ...book, versions: [...versions, other], canvas: { items } };

    return { ...item, planning, revisions: { ...item.revisions, planning: "rev-recovered" } };
  });

  const probe = Object.assign(
    { page: shown, agent: "claude" as const },
    { onRun: () => {}, settings: {}, busy: false },
  );

  const seen: Array<ReturnType<typeof pc.usePlanningController>> = [];

  function Harness() {
    seen.push(pc.usePlanningController({ ...probe, item }));

    return null;
  }

  const host = main.document.body.appendChild(main.document.createElement("div"));
  const container: Pick<Element, "nodeType"> = host;
  // SAFETY: React only uses the node methods the fake DOM implements.
  const root = createRoot(container as Element);
  let placed: unknown;

  try {
    await act(async () =>
      root.render(createElement(EditorContext, { value: session }, createElement(Harness))),
    );
    await act(async () => {
      placed = await seen[0]!.forkPrepared("mix:test", (_book, rowId) =>
        Option.some({ base: "v2", plan: prepared, place: { id: rowId, x: 0, y: 3 * ROW_STEP } }),
      );
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(rowIdOf(save.mock.calls[0]?.[1])).toBeTruthy();
    expect(read).toHaveBeenCalled();
    expect(placed).toBeUndefined();
    expect(focusedRow(item.id)).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    forgetFocusedRow(item.id);
  }
});
