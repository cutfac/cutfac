/* oxlint-disable unicorn/consistent-function-scoping -- test fakes stay grouped in the harness closure */
import { beforeAll, expect, spyOn } from "bun:test";

import { useSelector } from "@xstate/react";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createActor, type ActorRefFrom } from "xstate";

import type { Planning, PlanningChange, PlanVersion } from "../src/core/planning.ts";
import { ROW_STEP, type CanvasRow } from "../src/core/planningCanvas.ts";
import type { Concept } from "../src/core/storyboard.ts";
import type { ComposerBoxProps } from "../web/src/components/editor/composer-box.tsx";
import { en } from "../web/src/i18n/en.tsx";
import type { EditorSession as Session } from "../web/src/lib/editor-session.ts";
import { storyMachine } from "../web/src/lib/story-machine.ts";
import { board, FakeElement, installFakeWindow, main, type FakeNode } from "./canvasWindowDom.ts";
import { page, version } from "./canvasWindowPlanning.ts";
import { plan } from "./cutFixtures.ts";
import { episode } from "./editorTabsSupport.ts";

installFakeWindow();

export const loadMods = () =>
  Promise.all([
    import("../web/src/components/editor/canvas-row.tsx"),
    import("../web/src/components/editor/story-shot.tsx"),
    import("../web/src/components/editor/selection-bar.tsx"),
    import("../web/src/components/editor/planning-controller.tsx"),
    import("../web/src/components/editor/planning-context.ts"),
    import("../web/src/components/editor/story-interaction.tsx"),
    import("../web/src/components/editor/composer.tsx"),
    import("../web/src/components/editor/composer-box.tsx"),
    import("../web/src/components/editor/story-viewport.ts"),
    import("../web/src/components/editor/use-row-header-layout.ts"),
    import("../web/src/lib/editor-session.ts"),
    import("../web/src/lib/editor-context.ts"),
    import("../web/src/lib/item-store.ts"),
    import("../web/src/i18n/index.ts"),
    import("../web/src/api.ts"),
    import("../web/src/api/client.ts"),
    import("@xyflow/react"),
    import("../web/src/components/editor/mix-row.ts"),
    import("../web/src/components/editor/fork-recovery.ts"),
  ] as const);

export let m!: Awaited<ReturnType<typeof loadMods>>;

beforeAll(async () => {
  m = await loadMods();
});

export type Item = ReturnType<typeof episode>;

export type Interaction = ReturnType<
  (typeof import("../web/src/components/editor/story-interaction.tsx"))["useStoryInteraction"]
>;

export type MixForkPrepared = Parameters<
  (typeof import("../web/src/components/editor/mix-row.ts"))["createMixedRowFromCuts"]
>[0]["forkPrepared"];

export type Target = FakeElement | undefined;

export const H = (() => {
  const noop = () => {};

  const editorArgs = { onRun: noop, agent: "claude", settings: {}, busy: false } as const;
  const top: CanvasRow = { id: "top", kind: "row", version: "v1", x: 0, y: 0 };
  const bottom: CanvasRow = { id: "bottom", kind: "row", version: "v2", x: 0, y: ROW_STEP };
  const active = plan("door", "exit");

  const sibling = {
    ...plan("door"),
    shots: [{ ...plan("door").shots[0]!, visual: "Other door" }],
  };

  const boardVersion = (id: string, value: Concept, parent?: string) => ({
    ...version(id, parent),
    value: { kind: "board" as const, plan: value },
  });

  const paintedShot = (width: number, height: number) => ({
    ...active.shots[0]!,
    frame: {
      width,
      height,
      background: "#000000",
      layers: [
        {
          kind: "image" as const,
          id: "layer",
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          src: `history/compositions/assets/${"a".repeat(64)}.png`,
        },
      ],
    },
  });

  const retryArtwork = () => {
    const compatible = [
      boardVersion("v1", {
        ...active,
        shots: [paintedShot(1080, 1920), active.shots[1]!],
      }),
      boardVersion("v2", { ...sibling, shots: [paintedShot(1080, 1920)] }),
    ];

    const refreshed = [
      compatible[0]!,
      boardVersion("v2", { ...sibling, shots: [paintedShot(720, 1920)] }),
    ];

    return {
      page2: {
        ...pageShown,
        book: { ...book, versions: compatible },
        plan: compatible[0]!.value.plan,
        version: compatible[0]!,
      },
      freshBook: { ...book, versions: refreshed },
    };
  };

  const placeAt = (id: string) => ({ id, x: 0, y: 3 * ROW_STEP });

  const versions = [boardVersion("v1", active), boardVersion("v2", sibling)];
  const v1 = versions[0]!;
  const canvas = { items: [bottom, top] };
  const book = { ...page.book, versions, canvas };
  const pageShown = { ...page, book, plan: active, version: v1 };
  const a = { rowId: "top", versionId: "v1", number: 1 };
  const b = { rowId: "bottom", versionId: "v2", number: 1 };
  const cuts = [b, { ...a, number: 2 }, a];
  const dispose = (run: () => void) => ({ [Symbol.dispose]: run });

  const elements = (root: FakeNode): FakeElement[] =>
    root.childNodes.flatMap((node) =>
      node instanceof FakeElement ? [node, ...elements(node)] : [],
    );

  const find = (root: FakeNode, check: (node: FakeElement) => boolean) =>
    elements(root).find(check);

  const byRole = (root: FakeNode) =>
    elements(root).filter((node) => node.getAttribute("role") === "button");

  const openButton = (root: FakeNode) =>
    find(root, (node) => node.localName === "button" && node.textContent === en.canvas.openRow);

  const combineButton = (root: FakeNode) =>
    find(
      root,
      (node) => node.localName === "button" && node.textContent === en.canvasSelect.combineCuts,
    );

  const hasNestedRole = (node: FakeElement) => {
    for (let parent = node.parentNode; parent !== null; parent = parent.parentNode)
      if (parent instanceof FakeElement && parent.getAttribute("role") === "button") return true;

    return false;
  };

  const withPlanning = (item: Item, planning: Planning, rev: string) => ({
    ...item,
    planning,
    revisions: { ...item.revisions, planning: rev },
  });

  const rowIdOf = (change: PlanningChange | undefined) =>
    change?.kind === "fork" ? change.row?.id : undefined;

  const fire = async (
    host: FakeElement,
    type: string,
    target: Target,
    props: {
      detail?: number;
      shiftKey?: boolean;
      repeat?: boolean;
      isComposing?: boolean;
      key?: string;
    } = {},
  ) => {
    expect(target).toBeDefined();
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), props);
    Object.defineProperty(event, "target", { value: target });
    await act(async () => {
      host.dispatchEvent(event);
    });

    return event;
  };

  const clickOn = (
    host: FakeElement,
    target: Target,
    props: { detail?: number; shiftKey?: boolean } = {},
  ) => fire(host, "click", target, { detail: 1, shiftKey: false, ...props });

  const keyOn = (
    host: FakeElement,
    target: Target,
    key: string,
    props: { shiftKey?: boolean; repeat?: boolean } = {},
  ) => fire(host, "keydown", target, { key, shiftKey: false, repeat: false, ...props });

  const mount = async (node: ReactNode, session: Session) => {
    const host = main.document.body.appendChild(main.document.createElement("div"));
    const container: Pick<Element, "nodeType"> = host;
    // SAFETY: React only uses the node methods the fake DOM implements.
    const root = createRoot(container as Element);

    const render = (next: ReactNode) =>
      act(async () => {
        root.render(
          createElement(
            m[11].EditorContext,
            { value: session },
            createElement(m[16].ReactFlowProvider, null, next),
          ),
        );
      });

    await render(node);

    return {
      host,
      render,
      async [Symbol.asyncDispose]() {
        await act(async () => root.unmount());
        host.remove();
      },
    };
  };

  // SAFETY: the inactive card reads only layout.controls from the header layout state.
  const headerSpy = () =>
    spyOn(m[9], "useRowHeaderLayout").mockReturnValue({
      layout: { controls: "toolbar" },
    } as never);

  const setLocale = (locale: "en" | "ko") => act(async () => m[13].setLocale(locale));

  // SAFETY: Composer and ShotCard read only state and dispatch from the story interaction.
  const storySpy = (actor: ActorRefFrom<typeof storyMachine>) =>
    spyOn(m[5], "useStoryInteraction").mockReturnValue({
      state: actor.getSnapshot(),
      dispatch: actor.send,
    } as never);

  const selectionHarness = async (id: string) => {
    const item = { ...episode(id), planning: book };
    const store = m[12].itemStore(item.id, item);
    const revision = item.revisions.planning;
    await store.acceptPlanning(store.ticket(), { planning: book, revision });
    const opened = await board(item);
    const actor = createActor(storyMachine).start();

    const seen: Array<
      ReturnType<
        (typeof import("../web/src/components/editor/planning-controller.tsx"))["usePlanningController"]
      >
    > = [];

    function Harness() {
      const planning = m[3].usePlanningController({ ...editorArgs, page: pageShown, item });
      seen.push(planning);
      const state = useSelector(actor, (snapshot) => snapshot);

      return createElement(
        m[4].PlanningContext,
        { value: planning },
        createElement(m[2].SelectionBar, { state, dispatch: actor.send, blocked: false }),
      );
    }

    await opened.render(createElement(Harness));
    const host = main.document.body.children.at(-1)!;

    return {
      actor,
      host,
      item,
      opened,
      get planning() {
        return seen.at(-1)!;
      },
      async [Symbol.asyncDispose]() {
        actor.stop();
        await opened.unmount();
      },
    };
  };

  // SAFETY: RowNode reads only kind, row, plan and toggleCut from these test card data.
  const rowData = (toggled: number[]) =>
    Object.assign(
      { kind: "inactive", row: bottom, plan: sibling },
      { toggleCut: (number: number) => toggled.push(number) },
    ) as never;

  // SAFETY: ShotCard reads only these shot, state and handler fields while not editing.
  const shotData = (chosen: number[], edited: number[], toggled: number[]) =>
    Object.assign(
      { number: 1, shot: active.shots[0]!, start: 0, end: 1 },
      { locked: false, canDrag: false, editing: false, active: false },
      {
        choose: () => chosen.push(1),
        edit: () => edited.push(1),
        toggleCut: () => toggled.push(1),
      },
    ) as never;

  // SAFETY: RowNode and its cut read only canvas, page, item, show, forkRow and rowChanges.
  const rowPlanning = (seen: PlanVersion[]) =>
    ({
      ...editorArgs,
      canvas,
      page: pageShown,
      item: { ...episode("mix-row-ui"), planning: book },
      show: (target: PlanVersion) => seen.push(target),
      forkRow: async () => undefined,
      rowChanges: () => [],
    }) as never;

  // SAFETY: ShotCard reads only page, item, commitCanvas and cutEditing.
  const shotPlanning = (item: Item) =>
    ({
      ...editorArgs,
      canvas,
      page: pageShown,
      item,
      commitCanvas: async () => true,
      cutEditing: false,
    }) as never;

  // SAFETY: Composer reads only page, canvas, disabled, chat, revise and item.
  const composerPlanning = (
    item: Item,
    chat: () => Promise<boolean>,
    revise: () => Promise<boolean>,
  ) => ({ ...editorArgs, canvas, page: pageShown, item, disabled: false, chat, revise }) as never;

  // SAFETY: RowNode reads only id and data from its NodeProps.
  const rowNode = (data: never) =>
    createElement(m[0].rowTypes.row, { id: "row:bottom", data } as never);

  // SAFETY: ShotCard reads only id and data from its NodeProps.
  const shotNode = (data: never) =>
    createElement(m[1].shotTypes.shot, { id: "shot:door", data } as never);

  // SAFETY: pure mix tests read only page, canvas and item; sendOps succeeds without work.
  const mixRow = (
    forkPrepared: MixForkPrepared,
    extra: Partial<Parameters<(typeof m)[17]["createMixedRowFromCuts"]>[0]> = {},
  ) =>
    m[17].createMixedRowFromCuts({
      page: pageShown,
      canvas,
      cuts,
      item: { ...episode("mix-pure"), planning: book },
      session: new m[10].EditorSession(),
      titleSuffix: "Mix",
      forkPrepared,
      sendOps: async () => true,
      ...extra,
    });

  // SAFETY: the mock records only the props Composer hands ComposerBox.
  const captureBox = (seen: ComposerBoxProps[]) =>
    spyOn(m[7], "ComposerBox").mockImplementation(((shown: ComposerBoxProps) => {
      seen.push(shown);

      return null;
    }) as never);

  return {
    noop,
    top,
    bottom,
    active,
    sibling,
    versions,
    v1,
    canvas,
    book,
    shown: pageShown,
    a,
    b,
    cuts,
    boardVersion,
    paintedShot,
    retryArtwork,
    placeAt,
    dispose,
    elements,
    find,
    byRole,
    openButton,
    combineButton,
    hasNestedRole,
    withPlanning,
    rowIdOf,
    clickOn,
    keyOn,
    mount,
    headerSpy,
    setLocale,
    storySpy,
    selectionHarness,
    rowData,
    shotData,
    rowPlanning,
    shotPlanning,
    composerPlanning,
    rowNode,
    shotNode,
    captureBox,
    mixRow,
  };
})();
