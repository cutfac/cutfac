import { expect, mock, spyOn, test } from "bun:test";

import { Option } from "effect";
import { act, createElement, createRef } from "react";
import { toast } from "sonner";
import { createActor } from "xstate";

import type { PlanVersion } from "../src/core/planning.ts";
import { ROW_STEP } from "../src/core/planningCanvas.ts";
import type { ComposerBoxProps } from "../web/src/components/editor/composer-box.tsx";
import { en } from "../web/src/i18n/en.tsx";
import { storyMachine } from "../web/src/lib/story-machine.ts";
import { NO_TARGET } from "../web/src/lib/target.ts";
import { settle, version } from "./canvasWindowPlanning.ts";
import { episode } from "./editorTabsSupport.ts";
import { H, m, type Interaction, type MixForkPrepared } from "./mixRowUiSupport.ts";

const withLocale = async (next: "en" | "ko") => {
  const previous = m[13].currentLocale();
  await H.setLocale(next);

  return { [Symbol.asyncDispose]: () => H.setLocale(previous) };
};

test("inactive rows have no role button and their cuts handle pointer and keyboard toggles", async () => {
  using header = H.headerSpy();
  void header;
  const seen: PlanVersion[] = [];
  const toggled: number[] = [];
  const data = H.rowData(toggled);

  await using view = await H.mount(
    createElement(m[4].PlanningContext, { value: H.rowPlanning(seen) }, H.rowNode(data)),
    new m[10].EditorSession(),
  );

  const article = H.find(view.host, (entry) => entry.hasAttribute("data-free"));
  const open = H.openButton(view.host);
  const cut = H.byRole(view.host)[0];

  expect(article?.getAttribute("role")).toBeNull();
  expect(article?.getAttribute("tabindex")).toBeNull();
  expect(open).toBeDefined();
  expect(H.byRole(view.host)).toHaveLength(1);
  expect(cut && H.hasNestedRole(cut)).toBeFalse();
  await H.clickOn(view.host, open);
  await H.clickOn(view.host, cut, { shiftKey: true });
  expect(toggled).toEqual([1]);
  await H.clickOn(view.host, cut);
  await H.keyOn(view.host, cut, "Enter", { shiftKey: true, repeat: true });
  expect(toggled).toEqual([1]);
  await H.keyOn(view.host, cut, "Enter", { shiftKey: true });
  await H.keyOn(view.host, cut, " ", { shiftKey: true });
  await H.keyOn(view.host, cut, "Enter");
  expect(toggled).toEqual([1, 1, 1]);
  expect(seen).toEqual([H.versions[1]!, H.versions[1]!, H.versions[1]!]);
});

test("active cut Shift+Enter and Shift+Space toggle while repeat and plain keys keep their roles", async () => {
  const actor = createActor(storyMachine).start();
  using hook = H.storySpy(actor);
  void hook;
  const chosen: number[] = [];
  const edited: number[] = [];
  const toggled: number[] = [];
  const item = { ...episode("mix-shot-ui"), planning: H.book };
  const data = H.shotData(chosen, edited, toggled);

  await using view = await H.mount(
    createElement(m[4].PlanningContext, { value: H.shotPlanning(item) }, H.shotNode(data)),
    new m[10].EditorSession(),
  );

  const frame = H.find(view.host, (entry) => entry.hasAttribute("data-story-frame"));

  await H.keyOn(view.host, frame, "Enter", { shiftKey: true, repeat: true });
  expect(toggled).toEqual([]);
  await H.keyOn(view.host, frame, "Enter", { shiftKey: true });
  await H.keyOn(view.host, frame, " ", { shiftKey: true });
  expect(toggled).toEqual([1, 1]);
  await H.keyOn(view.host, frame, "Enter");
  expect(edited).toEqual([1]);
  await H.clickOn(view.host, frame, { detail: 0 });
  await H.clickOn(view.host, frame, { detail: 0, shiftKey: true });
  expect(chosen).toEqual([1]);
  actor.stop();
});

test("the story provider drops cuts when their row leaves the canvas", async () => {
  const session = new m[10].EditorSession();
  const item = { ...episode("mix-stale-cut"), planning: H.book };
  session.rememberItem(item);
  let interaction: Interaction | undefined;

  const Probe = () => ((interaction = m[5].useStoryInteraction()), null);
  const Story = () => createElement(m[5].StoryProvider, null, createElement(Probe));

  // SAFETY: StoryProvider reads only page and canvas from the planning context.
  const tree = (pageValue: typeof H.shown, canvasValue: typeof H.canvas) =>
    createElement(
      m[4].PlanningContext,
      { value: { page: pageValue, canvas: canvasValue, item } as never },
      createElement(Story),
    );

  const view = await H.mount(tree(H.shown, H.canvas), session);

  await act(async () => {
    interaction!.dispatch({ type: "select", cuts: [H.b] });
  });
  expect(interaction!.state.context.cuts.map((cut) => cut.shotId)).toEqual(["door"]);
  const stale = { ...H.book, canvas: { items: [H.top] } };
  await view.render(tree({ ...H.shown, book: stale }, stale.canvas));
  expect(interaction!.state.context.cuts).toEqual([]);
  expect(interaction!.state.context.selection).toBeUndefined();
  expect(interaction!.state.matches({ ready: "idle" })).toBeTrue();
  await view[Symbol.asyncDispose]();
});

test("a stale mix refuses a changed non-anchor source cut instead of posting again", async () => {
  await using view = await H.selectionHarness("mix-stale-source");
  using forgot = H.dispose(() => m[8].forgetFocusedRow(view.item.id));
  void forgot;

  const changed = {
    ...H.active,
    shots: [{ ...H.active.shots[0]!, visual: "Changed door" }, H.active.shots[1]!],
  };

  const draft = { base: "v1", token: "t2", value: { kind: "board" as const, plan: changed } };
  const refreshedBook = { ...H.book, drafts: [draft] };

  using save = spyOn(m[14].api, "changePlanning").mockRejectedValue(
    new m[15].StaleRevisionError({ part: "planning", current: "fresh", message: "stale" }),
  );

  using read = spyOn(m[14].api, "item").mockResolvedValue(
    H.withPlanning(view.item, refreshedBook, "rev-refreshed"),
  );

  await act(async () => view.actor.send({ type: "select", cuts: H.cuts }));
  await H.clickOn(view.host, H.combineButton(view.host));

  for (let i = 0; i < 30 && (save.mock.calls.length < 1 || view.planning.forking); i++)
    await settle();
  expect(save.mock.calls.length).toBe(1);
  expect(save.mock.calls[0]?.[1]).toMatchObject({ kind: "fork", base: "v2" });
  expect(read).toHaveBeenCalled();
  expect(m[8].focusedRow(view.item.id)).toBeUndefined();
  expect(view.opened.session.get("storyJump")).toBeUndefined();
  expect(view.planning.canvas.items).toEqual(H.canvas.items);
});

test("a mix after an uncertain duplicate uses its own row ID and never adopts the duplicate", async () => {
  await using view = await H.selectionHarness("mix-retry-id");
  using errors = spyOn(toast, "error").mockReturnValue("");
  using forgot = H.dispose(() => m[8].forgetFocusedRow(view.item.id));
  void forgot;
  const placeA = { id: "retry-duplicate-row", x: 0, y: 3 * ROW_STEP };
  const duplicateVersion = H.boardVersion("vA", H.sibling);
  const rowA = { ...H.bottom, id: placeA.id, version: duplicateVersion.id, y: placeA.y };

  const latestBook = {
    ...H.book,
    versions: [...H.versions, duplicateVersion],
    canvas: { items: [...H.canvas.items, rowA] },
  };

  using save = spyOn(m[14].api, "changePlanning").mockRejectedValue(new Error("offline"));

  using read = spyOn(m[14].api, "item")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(H.withPlanning(view.item, latestBook, "rev-latest"));

  await act(async () => {
    await view.planning.forkRow(H.bottom, placeA);
  });
  expect(save.mock.calls[0]?.[1]).toMatchObject({ kind: "fork", base: "v2", row: placeA });
  await act(async () => view.actor.send({ type: "select", cuts: H.cuts }));
  await H.clickOn(view.host, H.combineButton(view.host));

  for (let i = 0; i < 30 && (save.mock.calls.length < 2 || view.planning.forking); i++)
    await settle();
  expect(save.mock.calls[1]?.[1]).toMatchObject({ kind: "fork", base: "v2" });
  expect(H.rowIdOf(save.mock.calls[1]?.[1])).not.toBe(placeA.id);
  expect(read).toHaveBeenCalled();
  expect(errors).toHaveBeenCalled();
  expect(m[8].focusedRow(view.item.id)).toBeUndefined();
  expect(view.opened.session.get("storyJump")).toBeUndefined();
});

test("the cross-row composer is read-only, refusing submit, dictation and suggestion writes", async () => {
  using post = spyOn(m[14].api, "requestEdit");
  const boxes: ComposerBoxProps[] = [];
  using box = H.captureBox(boxes);
  const actor = createActor(storyMachine).start();
  actor.send({ type: "select", cuts: H.cuts });
  actor.send({ type: "write", text: "Make it brighter" });
  using hook = H.storySpy(actor);
  void hook;
  const session = new m[10].EditorSession();
  const item = { ...episode("composer-cross-row"), planning: H.book };
  session.rememberItem(item);
  const chat = mock(async () => true);
  const revise = mock(async () => false);
  const files = { paths: [], uploading: 0 };
  const prompt = { answering: false, suggestion: Option.none() };

  // SAFETY: Composer reads only these props for a cross-row selection blocked before sending.
  const composer = createElement(m[6].Composer, {
    item,
    hasContent: true,
    target: NO_TARGET,
    agent: "queue",
    picks: { claude: {}, codex: {}, opencode: {}, antigravity: {}, queue: {} },
    prompt,
    files,
    inputRef: createRef<HTMLTextAreaElement>(),
    reuse: createRef<(text: string) => void>(),
  } as never);

  await using holder = await H.mount(
    createElement(
      m[4].PlanningContext,
      { value: H.composerPlanning(item, chat, revise) },
      composer,
    ),
    session,
  );

  const props = boxes.at(-1)!;

  expect({ placeholder: props.placeholder, ready: props.ready, readOnly: props.readOnly }).toEqual({
    placeholder: en.canvasSelect.crossRowComposerHint,
    ready: false,
    readOnly: true,
  });
  await act(async () => props.onSend("steer"));
  await settle();
  expect([chat.mock.calls.length, revise.mock.calls.length, post.mock.calls.length]).toEqual([
    0, 0, 0,
  ]);

  box.mockRestore();
  const dictation = await import("../web/src/components/editor/dictation.tsx");
  const voiceEnabled: boolean[] = [];

  using voice = spyOn(dictation, "useDictation").mockImplementation((args) => {
    voiceEnabled.push(args.enabled);

    return { controls: null, locked: false, cancel: () => {} };
  });

  const bodies: string[] = [];
  const host = holder.host;

  const boxProps: ComposerBoxProps = {
    ...props,
    ideas: true,
    suggestion: { id: "s1", text: "Make it brighter" },
    onBody: (body) => bodies.push(body),
  };

  await holder.render(createElement(m[7].ComposerBox, boxProps));
  const chip = (t: string) => H.find(host, (n) => n.localName === "button" && n.textContent === t);

  expect([voice.mock.calls.length, voiceEnabled]).toEqual([1, [false]]);
  expect(H.find(host, (n) => n.hasAttribute("aria-keyshortcuts"))).toBeUndefined();
  expect(chip("Tighten the pacing")).toBeUndefined();
  expect(host.textContent).not.toContain("Make it brighter");
  expect(bodies).toEqual([]);

  await holder.render(createElement(m[7].ComposerBox, { ...boxProps, readOnly: false }));
  await H.clickOn(host, chip("Tighten the pacing"));
  expect(bodies).toEqual(["Tighten the pacing"]);
  actor.stop();
});

test("SelectionBar chips cross-row cuts and combines them below the lowest row in both languages", async () => {
  await using view = await H.selectionHarness("mix-ui");

  await using localized = await withLocale("en");
  void localized;
  using forgot = H.dispose(() => m[8].forgetFocusedRow(view.item.id));
  void forgot;

  using save = spyOn(m[14].api, "changePlanning").mockImplementation(async (_, change) => {
    if (change.kind !== "fork" || !change.row) throw new Error("Expected a placed fork");
    const added = { ...version("mixed", change.base), value: change.value };
    const row = { ...change.row, kind: "row" as const, version: added.id };

    const planning = {
      ...H.book,
      versions: [...H.versions, added],
      canvas: { items: [...H.canvas.items, row] },
    };

    return { planning, revision: "next" };
  });

  await H.setLocale("en");
  await act(async () => view.actor.send({ type: "select", cuts: [H.b] }));
  expect(view.host.textContent).toContain("1 cut · 1 row");
  await H.setLocale("ko");
  expect(view.host.textContent).toContain("컷 1개 · 줄 1개");
  await H.setLocale("en");
  await act(async () => view.actor.send({ type: "select", cuts: H.cuts }));
  expect(view.host.textContent).toContain("3 cuts · 2 rows");
  await H.setLocale("ko");
  expect(view.host.textContent).toContain("컷 3개 · 줄 2개");
  await H.setLocale("en");
  await H.clickOn(view.host, H.combineButton(view.host));

  for (let i = 0; i < 30 && (save.mock.calls.length < 1 || view.planning.forking); i++)
    await settle();
  expect(save.mock.calls[0]?.[3]).toMatchObject({ planning: view.item.revisions.planning });
  const fork = save.mock.calls[0]?.[1];

  if (fork?.kind !== "fork" || fork.value.kind !== "board") throw new Error("Missing board fork");
  expect(fork).toMatchObject({ base: "v2", row: { x: 0, y: 2 * ROW_STEP } });
  const combined = fork.value.plan;
  const shotIds = combined.shots.map((shot) => shot.id!);
  expect(combined.title).toBe("Plan · Mix");
  expect(combined.shots.map((shot) => shot.visual).join("|")).toBe(
    "Shot door|Other door|Shot exit",
  );
  expect(new Set(shotIds).size).toBe(3);
  expect(m[8].focusedRow(view.item.id)).toBe(`row:${fork.row?.id}`);
  expect(m[8].focusedCompanion(view.item.id)).toBe("row:bottom");
  expect(view.opened.session.get("storyJump")?.version).toBe("mixed");
  expect(view.opened.session.get("storyJump")?.target.selected).toEqual([1, 2, 3]);
  expect(view.opened.session.get("storyJump")?.target.shotIds).toEqual(shotIds);
  expect(view.opened.session.get("storyPick")?.version).toBe("mixed");
  expect(view.planning.forking).toBeFalse();
});

test("two rows sharing one version stay cross-row cuts instead of collapsing to one target", async () => {
  const ar = { ...H.a, shotId: "door" };
  const twin = { ...H.top, id: "twin", y: 2 * ROW_STEP };
  const twinCanvas = { items: [H.top, twin, H.bottom] };
  const twinCut = { rowId: "twin", versionId: "v1", number: 2 };
  const picked = [ar, twinCut];

  expect(m[17].crossRowSelection(picked, twinCanvas, H.shown)).toEqual(
    Option.some({ target: undefined, items: [], cuts: [ar, { ...twinCut, shotId: "exit" }] }),
  );
  expect(
    m[17].canCombineCrossRowCuts({ page: H.shown, cuts: picked, items: [], ends: [] }),
  ).toBeTrue();
});

test("a refreshed book missing a source row's plan refuses instead of using the rendered plan", async () => {
  const dropped = { ...H.book, versions: [H.versions[1]!] };

  const forkPrepared: MixForkPrepared = async (_key, prepare) => {
    expect(Option.isNone(prepare(dropped, "row-id"))).toBeTrue();

    return undefined;
  };

  expect(await H.mixRow(forkPrepared, { cuts: [H.b, H.a] })).toBeFalse();
});

test("mix shot IDs stay stable across retries and matchedForkRow requires matching IDs", async () => {
  const sourceBook = H.book;

  const forkPrepared: MixForkPrepared = async (_key, prepare) => {
    const first = Option.getOrThrow(prepare(sourceBook, "stable-row"));
    const second = Option.getOrThrow(prepare(sourceBook, "stable-row"));

    expect(second.plan).toEqual(first.plan);
    expect(new Set(first.plan.shots.map((shot) => shot.id)).size).toBe(3);

    const added = H.boardVersion("stable", first.plan, "v2");
    const row = { ...H.bottom, id: "stable-row", version: added.id, y: 2 * ROW_STEP };

    const planning = {
      ...sourceBook,
      versions: [...H.versions, added],
      canvas: { items: [...H.canvas.items, row] },
    };

    expect(
      Option.getOrThrow(m[18].matchedForkRow(planning, "stable-row", "v2", first.plan)),
    ).toEqual({ id: "stable-row", x: 0, y: 2 * ROW_STEP });

    const altered = {
      ...first.plan,
      shots: first.plan.shots.map((shot, i) => (i === 2 ? { ...shot, id: "other-id" } : shot)),
    };

    expect(Option.isNone(m[18].matchedForkRow(planning, "stable-row", "v2", altered))).toBeTrue();

    return undefined;
  };

  expect(await H.mixRow(forkPrepared)).toBeFalse();
});

test("artwork incompatibility found on fresh-book retry reports a localized error", async () => {
  using errors = spyOn(toast, "error").mockReturnValue("");
  const { page2, freshBook } = H.retryArtwork();

  const forkPrepared: MixForkPrepared = async (_key, prepare) => {
    expect(Option.isNone(prepare(freshBook, "row-id"))).toBeTrue();

    return undefined;
  };

  await using localized = await withLocale("ko");
  void localized;
  expect(await H.mixRow(forkPrepared, { page: page2, cuts: [H.b, H.a] })).toBeFalse();
  expect(errors).toHaveBeenCalledWith("고른 컷의 화면 크기가 달라 한 줄로 합칠 수 없어요.");
});

test("a fork acknowledgement with the same row ID and parent but another plan is rejected", async () => {
  await using view = await H.selectionHarness("mix-ack-replay");
  using forgot = H.dispose(() => m[8].forgetFocusedRow(view.item.id));
  void forgot;

  using save = spyOn(m[14].api, "changePlanning").mockImplementation(async (_, change) => {
    if (change.kind !== "fork" || !change.row) throw new Error("Expected a placed fork");

    const replayed = {
      ...version("replayed", change.base),
      value: { kind: "board" as const, plan: { ...H.active, title: "Replayed" } },
    };

    const row = { ...change.row, kind: "row" as const, version: replayed.id };

    const planning = {
      ...H.book,
      versions: [...H.versions, replayed],
      canvas: { items: [...H.canvas.items, row] },
    };

    return { planning, revision: "next" };
  });

  const attempt = () =>
    view.planning.forkPrepared("ack-replay", (_book, rowId) =>
      Option.some({ base: "v2", plan: H.active, place: H.placeAt(rowId) }),
    );

  await act(async () => expect(await attempt()).toBeUndefined());
  await act(async () => expect(await attempt()).toBeUndefined());
  expect(save).toHaveBeenCalledTimes(2);
  expect(H.rowIdOf(save.mock.calls[0]?.[1])).toBeTruthy();
  expect(H.rowIdOf(save.mock.calls[1]?.[1])).not.toBe(H.rowIdOf(save.mock.calls[0]?.[1]));
  await act(async () =>
    expect(await view.planning.forkRow(H.bottom, H.placeAt("ack-dup"))).toBeUndefined(),
  );
  expect(H.rowIdOf(save.mock.calls[2]?.[1])).toBe("ack-dup");
  expect(m[8].focusedRow(view.item.id)).toBeUndefined();
});

test("a duplicate retry reuses its ID only while the source row content stays the same", async () => {
  await using view = await H.selectionHarness("mix-dup-key");
  using errors = spyOn(toast, "error").mockReturnValue("");
  void errors;
  using save = spyOn(m[14].api, "changePlanning").mockRejectedValue(new Error("offline"));

  const source = { ...H.sibling, title: "Changed" };

  const changed = {
    ...H.book,
    drafts: [{ base: "v2", token: "t2", value: { kind: "board" as const, plan: source } }],
  };

  let reads = 0;

  using read = spyOn(m[14].api, "item").mockImplementation(async () => {
    reads += 1;

    if (reads === 1 || reads === 3) throw new Error("offline");

    return H.withPlanning(view.item, reads === 2 ? H.book : changed, `rev-${reads}`);
  });

  void read;
  const place = H.placeAt;

  await act(async () =>
    expect(await view.planning.forkRow(H.bottom, place("first"))).toBeUndefined(),
  );
  await act(async () =>
    expect(await view.planning.forkRow(H.bottom, place("second"))).toBeUndefined(),
  );
  expect(H.rowIdOf(save.mock.calls[0]?.[1])).toBe("first");
  expect(H.rowIdOf(save.mock.calls[1]?.[1])).toBe("first");
  const store = m[12].itemStore(view.item.id, view.item);

  await store.acceptPlanning(store.ticket(), { planning: changed, revision: "rev-2" });
  await act(async () =>
    expect(await view.planning.forkRow(H.bottom, place("third"))).toBeUndefined(),
  );
  expect(H.rowIdOf(save.mock.calls[2]?.[1])).toBe("third");
  expect(errors).toHaveBeenCalled();
});
