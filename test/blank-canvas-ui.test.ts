import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";

import { Option } from "effect";
import { act, createElement, createRef } from "react";

import type { CanvasItem } from "../src/core/planningCanvas.ts";
import type { ItemDetail } from "../web/src/api.ts";
import type { CreativePage } from "../web/src/components/editor/creative-page.ts";
import type { usePlanningController } from "../web/src/components/editor/planning-controller.tsx";
import { EditorContext } from "../web/src/lib/editor-context.ts";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import type { SubmitStory } from "../web/src/lib/story-machine.ts";
import { NO_TARGET } from "../web/src/lib/target.ts";
import { episode } from "./editorTabsSupport.ts";
import {
  api,
  applyPointerRequestEnv,
  captured,
  Composer,
  frameUrl,
  holdFrame,
  i18n,
  noop,
  opened,
  receipt,
  releaseFrame,
  resetPointerRequests,
  restorePointerRequestEnv,
  settle,
  show,
  teaserPart,
} from "./pointerRequestSupport.ts";

const { startBlankCanvas, startVideo } = await import("../web/src/views/new-video-start.ts");

const { itemStore } = await import("../web/src/lib/item-store.ts");

const { clearHandedPointers } = await import("../web/src/lib/pointer-handoff.ts");

const { BLANK_CANVAS_KEY, BLANK_CANVAS_PICK, useStoryPage } =
  await import("../web/src/components/editor/creative-page.ts");

const { planningRequests } = await import("../web/src/components/editor/planning-request.ts");

const { buildCanvasNodes } = await import("../web/src/components/editor/canvas-nodes.ts");

beforeAll(applyPointerRequestEnv);

afterEach(() => {
  resetPointerRequests();
  clearHandedPointers();
});

afterAll(restorePointerRequestEnv);

const clip = { name: "clip.mp4", kind: "video" as const, size: 5, mtime: 1 };

const noPlan = { version: 1 as const, created: "1", versions: [], drafts: [] };

const emptyBook = (items: readonly CanvasItem[]) => ({ ...noPlan, canvas: { items } });

test("starting blank saves held files and opens the blank canvas without posting a request", async () => {
  const item = episode("blank-files");
  const footage = new File(["video"], clip.name, { type: "video/mp4" });
  const file = new File(["brief"], "brief.txt");

  const reference = {
    path: "references/brief.txt",
    name: file.name,
    size: 5,
    mtime: 1,
    dir: false,
  };

  const filmed = { ...item, media: [clip] };
  const final = { ...filmed, references: [reference] };

  using create = spyOn(api, "createItem").mockResolvedValue(item);
  using media = spyOn(api, "uploadMedia").mockResolvedValue(filmed);

  using refs = spyOn(api, "uploadReferences").mockResolvedValue({
    item: final,
    added: [reference.path],
  });

  using post = spyOn(api, "requestEdit").mockResolvedValue(receipt);

  expect(
    await startBlankCanvas({
      title: Option.none(),
      fallback: "Untitled",
      footage,
      uploads: [{ file, path: file.name }],
    }),
  ).toBe(true);
  expect(create).toHaveBeenCalledWith({ title: "Untitled" });
  expect([media.mock.calls.length, refs.mock.calls[0]?.[1][0]?.file]).toEqual([1, file]);
  expect(itemStore(item.id).data?.references).toEqual([reference]);
  expect(post).not.toHaveBeenCalled();
  expect(opened).toEqual(["#/item/blank-files"]);

  await using canvas = await open(final);
  expect(canvas.page()?.kind).toBe("blank");

  const feedback = {
    id: "draw",
    at: "1",
    author: "user",
    status: "open",
    body: "Draw a title",
    canvas: { selected: [], revision: 1 },
  } as const;

  act(() => canvas.session.set("storyPick", { id: "draw", index: 0, back: BLANK_CANVAS_PICK }));
  await canvas.display({ ...final, doc: { ...final.doc, feedback: [feedback] } });
  expect(canvas.page()?.kind).toBe("blank");
});

async function open(item: ItemDetail) {
  const session = new EditorSession();
  session.rememberItem(item);
  const pages: (CreativePage | undefined)[] = [];

  function Probe({ data }: { data: ItemDetail }) {
    pages.push(useStoryPage(data, session.getRun()));

    return null;
  }

  const view = (data: ItemDetail) =>
    createElement(EditorContext, { value: session }, createElement(Probe, { data }));

  const mounted = await show(view(item));

  return {
    ...mounted,
    session,
    page: () => pages.at(-1),
    display: (data: ItemDetail) => mounted.update(view(data)),
  };
}

const refsOf = () => ({
  inputRef: createRef<HTMLTextAreaElement>(),
  reuse: createRef<(text: string) => void>(),
});

function composerProps(data: ItemDetail, refs: ReturnType<typeof refsOf>) {
  return {
    ...refs,
    item: data,
    media: undefined,
    hasContent: false,
    target: NO_TARGET,
    statuses: undefined,
    agent: "claude" as const,
    picks: { claude: {}, codex: {}, opencode: {}, antigravity: {}, queue: {} },
    onPick: noop,
    running: false,
    steering: false,
    prompt: { answering: false, suggestion: Option.none() },
    files: { paths: [], uploading: 0, add: noop, attach: noop, detach: noop, clear: noop },
    onRun: noop,
    onClearTarget: noop,
    onStop: noop,
  };
}

function requestsFor(item: ItemDetail, page: CreativePage, session: EditorSession) {
  return planningRequests({
    page,
    item,
    session,
    story: i18n.messages().story,
    agent: "claude",
    settings: {},
    attachments: [],
    disabled: false,
    writer: { flush: async () => undefined },
    settledOps: async () => true,
    onRun: session.setRun,
  });
}

async function editorFor(
  item: ItemDetail,
  session: EditorSession,
  options: { revise?: SubmitStory; story?: boolean } = {},
) {
  const { PlanningContext } = await import("../web/src/components/editor/planning-context.ts");

  const { StoryProvider, useStoryInteraction } =
    await import("../web/src/components/editor/story-interaction.tsx");

  type Planning = ReturnType<typeof usePlanningController>;

  const pages: (CreativePage | undefined)[] = [];
  const interactions: Array<ReturnType<typeof useStoryInteraction>> = [];
  const refs = refsOf();

  function Interaction() {
    interactions.push(useStoryInteraction());

    return null;
  }

  function Probe({ data }: { data: ItemDetail }) {
    const page = useStoryPage(data, session.getRun());
    pages.push(page);

    const composer = createElement(Composer, composerProps(data, refs));

    if (!page) return composer;

    const board: Pick<Planning, "page" | "canvas" | "disabled" | "chat" | "revise"> = {
      page,
      canvas: page.book.canvas ?? { items: [] },
      disabled: false,
      chat: async () => true,
      revise: options.revise ?? (async () => false),
    };

    // SAFETY: Composer and StoryProvider read only page, canvas, disabled, chat and revise.
    return createElement(
      PlanningContext,
      { value: board as Planning },
      options.story
        ? createElement(StoryProvider, null, createElement(Interaction), composer)
        : composer,
    );
  }

  const page = await show(
    createElement(EditorContext, { value: session }, createElement(Probe, { data: item })),
  );

  return { page, pages, interactions, [Symbol.asyncDispose]: page[Symbol.asyncDispose] };
}

test("a failed first request with a restored draft stays on its retry path, not a blank canvas chat", async () => {
  const item = { ...episode("failed-draft") };
  const body = "Suggest video ideas about glassblowing";
  using create = spyOn(api, "createItem").mockResolvedValue(item);

  using post = spyOn(api, "requestEdit")
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue({ ...receipt, item });

  expect(
    await startVideo({
      plan: { message: body, creative: { kind: "ideas" } as const, planning: false },
      title: Option.none(),
      fallback: "Untitled",
      agent: "claude",
      settings: {},
      versions: 1,
      footage: undefined,
      uploads: [],
      pointers: [],
    }),
  ).toBe(true);
  expect(create).toHaveBeenCalledWith({ title: "Untitled" });

  const session = new EditorSession();
  const store = itemStore(item.id);

  using get = spyOn(api, "item").mockResolvedValue(item);

  await store.refresh();
  expect(get).toHaveBeenCalled();
  session.rememberItem(item);

  const editor = await editorFor(item, session);
  await using page = editor.page;

  await settle();
  expect(editor.pages.at(-1)).toBeUndefined();
  expect(page.box().body).toBe(body);
  await act(() => page.box().onSend("steer"));
  await settle();
  const [first, retry] = post.mock.calls.map(([, input]) => input);
  expect(retry).toEqual(first);
  expect(retry?.creative).toMatchObject({ kind: "ideas" });
});

test("a fresh canvas can close, stays closed over footage and reopens explicitly", async () => {
  const item = episode("blank-reopen");
  await using canvas = await open(item);
  expect(canvas.page()?.kind).toBe("blank");
  act(() => canvas.session.set("message", "Warmer"));
  expect(canvas.page()?.kind).toBe("blank");
  act(() => canvas.session.rememberPromptDrafts(BLANK_CANVAS_KEY, new Map([["[]", "Brighter"]])));
  expect(canvas.page()?.kind).toBe("blank");

  const feedback = {
    id: "edit",
    at: "1",
    author: "user",
    status: "open",
    body: "Develop this",
    canvas: { selected: ["n"], revision: 1 },
  } as const;

  await canvas.display({ ...item, doc: { ...item.doc, feedback: [feedback] } });
  expect(canvas.page()).toMatchObject({ kind: "blank", queued: true, feedback: { id: "edit" } });
  act(() => canvas.session.set("storyPick", null));
  expect(canvas.page()).toBeUndefined();
  await canvas.display({ ...item, media: [clip] });
  act(() => canvas.session.set("storyPick", undefined));
  expect(canvas.page()).toBeUndefined();
  act(() => canvas.session.set("storyPick", BLANK_CANVAS_PICK));
  expect(canvas.page()?.kind).toBe("blank");
});

test("a blank scene has no temporary row and its notes remain draggable with cuts locked", () => {
  const board = buildCanvasNodes({
    book: { version: 1, created: "1", versions: [], drafts: [] },
    canvas: { items: [{ kind: "note", id: "n", text: "Night", x: 0, y: 0 }] },
    pageKey: "blank",
    plan: undefined,
    shown: undefined,
    beats: [],
    locked: true,
    editing: false,
    blocked: false,
    pan: false,
    comparing: false,
    previewing: false,
    updated: false,
    compare: undefined,
    index: 0,
    selection: undefined,
    selectedItems: [],
    edit: undefined,
    selectItem: noop,
    choose: noop,
    cancel: noop,
    dispatch: noop,
    change: noop,
    refit: noop,
  });

  expect(board.nodes.map(({ type, draggable }) => [type, draggable])).toEqual([["free", true]]);
  expect(board.active).toBeUndefined();
});

test("blank requests distinguish a selection from brainstorming about the whole canvas and reject changed notes", async () => {
  const note = { id: "n", kind: "note", x: 0, y: 0, text: "Night", rev: 1 } as const;

  const planning = emptyBook([note]);

  const item = { ...episode("blank-requests"), planning };
  await using canvas = await open(item);
  const page = canvas.page();

  if (page?.kind !== "blank") throw new Error("No blank canvas");
  const { session } = canvas;
  using post = spyOn(api, "requestEdit").mockResolvedValue({ ...receipt, item });

  const requests = requestsFor(item, page, session);

  await requests.revise("Change this", undefined, ["n"]);
  await requests.chat("Brainstorm a film");
  await requests.chat("/storyboard");
  expect(post.mock.calls.map(([, input]) => [input.canvas?.selected, input.creative])).toEqual([
    [["n"], undefined],
    [[], { kind: "ideas", conversation: true }],
    [[], undefined],
  ]);
  const store = itemStore(item.id);
  await store.acceptPlanning(store.ticket(), {
    revision: "changed",
    planning: { ...planning, canvas: { items: [{ ...note, text: "Day", rev: 2 }] } },
  });
  expect(await requests.revise("Change this", undefined, ["n"])).toBe(false);
  expect(await requests.chat("Brainstorm another film")).toBe(false);
  expect(post).toHaveBeenCalledTimes(3);
});

test("a blank selection of a bound arrow is rejected when its bound note moves", async () => {
  const bound = { id: "n", kind: "note", x: 0, y: 0, text: "Night", rev: 1 } as const;

  const arrow = {
    id: "a",
    kind: "arrow",
    x: 0,
    y: 0,
    start: { x: 0, y: 0 },
    end: { x: 10, y: 0, bind: { to: bound.id } },
  } as const;

  const planning = emptyBook([bound, arrow]);

  const item = { ...episode("blank-arrow"), planning };
  await using canvas = await open(item);
  const page = canvas.page();

  if (page?.kind !== "blank") throw new Error("No blank canvas");
  const { session } = canvas;
  using post = spyOn(api, "requestEdit").mockResolvedValue({ ...receipt, item });

  const requests = requestsFor(item, page, session);

  const store = itemStore(item.id);
  await store.acceptPlanning(store.ticket(), {
    revision: "moved",
    planning: { ...planning, canvas: { items: [{ ...bound, x: 300, rev: 2 }, arrow] } },
  });

  expect(await requests.revise("Point here", undefined, ["a"])).toBe(false);
  expect(post).not.toHaveBeenCalled();
});

test("starting blank keeps the unsent prompt and videos with their frames", async () => {
  const item = episode("blank-handoff");
  using create = spyOn(api, "createItem").mockResolvedValue(item);
  const part = teaserPart("blank-kept");

  const video = {
    title: Option.none(),
    fallback: "Untitled",
    message: "Make it warmer",
    pointers: [part],
  };

  holdFrame("blank-kept", captured());
  expect(await startBlankCanvas(video)).toBe(true);
  await using canvas = await open(item);
  expect([create.mock.calls.length, canvas.session.get("message")]).toEqual([1, "Make it warmer"]);
  expect(canvas.session.get("pointers").map(({ pointer }) => pointer)).toEqual([part]);
  expect(Option.isSome(frameUrl("blank-kept"))).toBe(true);
  releaseFrame("blank-kept");
});

test("a blank canvas selection request ignores a restored first draft", async () => {
  const note = { id: "n", kind: "note", x: 0, y: 0, text: "Night", rev: 1 } as const;
  const item = { ...episode("failed-blank-selection"), planning: emptyBook([note]) };
  const session = new EditorSession();
  session.rememberItem(item);
  session.restoreFirstDraft({
    message: "Make a film",
    versions: 1,
    creative: { kind: "ideas" },
    agent: "claude",
    settings: {},
    attachments: [],
    pointers: [],
    attempt: undefined,
  });
  act(() => session.set("storyPick", BLANK_CANVAS_PICK));
  const calls: Parameters<SubmitStory>[] = [];

  await using editor = await editorFor(item, session, {
    story: true,
    revise: async (...args) => {
      calls.push(args);

      return true;
    },
  });

  await act(() => editor.interactions.at(-1)!.dispatch({ type: "select", items: ["n"] }));
  await act(() => editor.interactions.at(-1)!.dispatch({ type: "write", text: "Change this" }));
  await act(() => editor.page.box().onSend("steer"));
  await settle();
  expect(calls).toEqual([["Change this", undefined, ["n"]]]);
});

test("a slash command on an empty blank canvas sends no automatic creative request", async () => {
  const item = episode("blank-slash-empty");
  await using canvas = await open(item);
  const page = canvas.page()!;

  using post = spyOn(api, "requestEdit").mockResolvedValue({ ...receipt, item });
  const requests = requestsFor(item, page, canvas.session);
  expect(await requests.chat("/storyboard")).toBe(true);
  expect(post.mock.calls.map(([, input]) => [input.creative, input.canvas?.selected])).toEqual([
    [undefined, []],
  ]);
});
