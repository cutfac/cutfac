import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";

import { Option, Schema } from "effect";
import { act, createElement, createRef, useLayoutEffect, type ComponentProps } from "react";

import { FeedbackInput } from "../src/core/schema.ts";
import type { AgentStatus, EditReceipt, Feedback, ItemDetail } from "../web/src/api.ts";
import { en } from "../web/src/i18n/en.tsx";
import { EditorContext } from "../web/src/lib/editor-context.ts";
import { EditorSession, useEditorSession } from "../web/src/lib/editor-session.ts";
import { clearHandedPointers } from "../web/src/lib/pointer-handoff.ts";
import { NO_TARGET } from "../web/src/lib/target.ts";
import type { FirstVideo } from "../web/src/views/new-video-start.ts";
import {
  api,
  applyPointerRequestEnv,
  Composer,
  i18n,
  made,
  NewVideo,
  noop,
  opened,
  receipt,
  recap,
  resetPointerRequests,
  restorePointerRequestEnv,
  sendRequest,
  settle,
  show,
} from "./pointerRequestSupport.ts";

const { useModelPicks } = await import("../web/src/hooks.ts");

const { useAttachments } = await import("../web/src/components/editor/attachments.tsx");

const { startVideo } = await import("../web/src/views/new-video-start.ts");

beforeAll(applyPointerRequestEnv);

afterEach(() => {
  clearHandedPointers();
  resetPointerRequests();
});

afterAll(restorePointerRequestEnv);

const statuses: AgentStatus[] = [
  {
    agent: "codex",
    installed: true,
    connected: true,
    models: [
      { id: "gpt-5", label: "GPT 5", efforts: ["medium", "high"] },
      { id: "gpt-custom", label: "Custom", efforts: ["low", "medium"] },
    ],
    efforts: ["medium"],
  },
];

function EditorChat({
  item,
  ...refs
}: Pick<ComponentProps<typeof Composer>, "item" | "inputRef" | "reuse">) {
  const session = useEditorSession();
  useLayoutEffect(() => session.rememberItem(item), [session, item]);
  const { chosen, picks, pick } = useModelPicks(statuses, "/work", item.id);

  return createElement(Composer, {
    ...refs,
    item,
    media: item.media[0],
    hasContent: item.media.length > 0,
    target: NO_TARGET,
    statuses,
    agent: chosen ?? "claude",
    picks,
    onPick: pick,
    running: false,
    steering: false,
    prompt: { answering: false, suggestion: Option.none() },
    files: useAttachments(item.id, noop),
    onItem: noop,
    onRun: noop,
    onClearTarget: noop,
    onStop: noop,
  });
}

function editor(item: ItemDetail, session = new EditorSession()) {
  return createElement(
    EditorContext,
    { value: session },
    createElement(EditorChat, {
      item,
      inputRef: createRef<HTMLTextAreaElement>(),
      reuse: createRef<(body: string) => void>(),
    }),
  );
}

async function submit(page: Awaited<ReturnType<typeof show>>) {
  await act(() => page.box().onSend("steer"));
  await settle();
}

async function openEditor(page: Awaited<ReturnType<typeof show>>, item: ItemDetail) {
  await submit(page);
  expect(opened).toEqual([`#/item/${item.id}`]);
  await page.update(editor(item));
}

const settings = { model: "gpt-5", effort: "high" };

test("a failed first send retries from chat with its original key and files; editing it starts a new request", async () => {
  using words = spyOn(i18n, "useMessages");
  const body = "Make two cuts with this pacing";
  const path = "references/notes-2.txt";
  const reference = { path, name: "notes-2.txt", size: 4, mtime: 1, dir: false };
  const item = { ...made, references: [reference] };
  using create = spyOn(api, "createItem").mockResolvedValue(made);
  using upload = spyOn(api, "uploadReferences").mockResolvedValue({ item, added: [path] });

  using post = spyOn(api, "requestEdit")
    .mockRejectedValueOnce(new Error("Lost response"))
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue({ ...receipt, item });

  words.mockReturnValue(en);
  await using page = await show(createElement(NewVideo, { defaultAgent: "claude" }));
  await act(() => {
    page.box().onBody(body);
    page.box().onPick("codex", settings);
    page.box().onVersions(2);
    page.box().onFiles([{ file: new File(["note"], "notes.txt"), path: "notes.txt" }]);
    page.box().pointerInput?.onAdd(recap);
  });
  await openEditor(page, item);
  const box = page.box();
  expect([
    box.body,
    box.agent,
    box.picks[box.agent],
    box.versions,
    box.pointerInput?.pointers,
  ]).toEqual([body, "codex", settings, 2, [recap]]);
  await act(() => box.onSend("steer"));
  await settle();
  const [first, retry] = post.mock.calls.map(([, input]) => input);
  expect(first?.requestKey).toBeString();
  expect(retry?.requestKey).toBe(first?.requestKey);
  expect(retry?.attachments).toEqual([path]);
  expect(retry).toEqual(first);

  const edited = "Keep only the opening";
  await act(() => page.box().onBody(edited));
  await act(() => page.box().onSend("steer"));
  await settle();
  const changed = post.mock.calls[2]?.[1];
  expect(changed).toMatchObject({
    body: edited,
    attachments: [path],
    requestKey: expect.any(String),
  });
  expect(changed?.requestKey).not.toBe(first?.requestKey);
  expect([create.mock.calls.length, upload.mock.calls.length, page.box().body]).toEqual([1, 1, ""]);
});

test("sending the restored ideas request unchanged keeps its stage and first key", async () => {
  using words = spyOn(i18n, "useMessages");
  using create = spyOn(api, "createItem");
  const body = "Suggest video ideas about glassblowing";

  using post = spyOn(api, "requestEdit")
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue({ ...receipt, item: made });

  words.mockReturnValue(en);
  create.mockResolvedValue(made);
  await using page = await show(createElement(NewVideo, { defaultAgent: "claude" }));
  await act(() => {
    page.box().onPick("claude", {});
    page.box().onBody(body);
  });
  await openEditor(page, made);
  expect(page.box().body).toBe(body);
  await submit(page);
  const [first, retry] = post.mock.calls.map(([, input]) => input);
  expect(first?.creative?.kind).toBe("ideas");
  expect(retry?.requestKey).toBe(first?.requestKey);
  expect(retry).toEqual(first);
});

test("a failed footage upload opens the made video with the draft even without pointer chips", async () => {
  using words = spyOn(i18n, "useMessages");
  using create = spyOn(api, "createItem");
  using upload = spyOn(api, "uploadMedia").mockRejectedValue(new Error("Offline"));
  using post = spyOn(api, "requestEdit").mockResolvedValue({ ...receipt, item: made });
  const body = "Trim the opening";
  const file = new File(["frames"], "clip.mp4", { type: "video/mp4" });
  words.mockReturnValue(en);
  create.mockResolvedValue(made);
  await using page = await show(createElement(NewVideo, { defaultAgent: "claude" }));
  await page.drop([{ file, path: file.name }]);
  await act(() => {
    page.box().onBody(body);
    page.box().onPick("codex", settings);
  });
  await openEditor(page, made);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(post).not.toHaveBeenCalled();
  const box = page.box();
  expect([box.body, box.agent, box.picks[box.agent]]).toEqual([body, "codex", settings]);
});

const idea = "Suggest a video about the tide";

const notes = { file: new File(["notes"], "notes.txt"), path: "notes.txt" };

const reference = { path: "references/notes.txt", name: notes.path, size: 5, mtime: 1, dir: false };

const withNotes = { ...made, references: [reference] };

async function startIdeas(changes: Partial<FirstVideo> = {}) {
  using create = spyOn(api, "createItem");
  create.mockResolvedValue(made);
  await startVideo({
    plan: { message: idea, creative: { kind: "ideas" }, planning: true },
    title: Option.some("Tide"),
    fallback: "Untitled",
    agent: "codex",
    settings,
    versions: 1,
    footage: undefined,
    uploads: [],
    pointers: [],
    ...changes,
  });
}

function failFirstPost(item = made) {
  return spyOn(api, "requestEdit")
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue({ ...receipt, item });
}

test("an upload failure before posting keeps the ideas stage for one successful retry only", async () => {
  using upload = spyOn(api, "uploadReferences").mockRejectedValue(new Error("Offline"));
  using post = spyOn(api, "requestEdit").mockResolvedValue({ ...receipt, item: made });
  await startIdeas({ uploads: [notes] });
  expect(post).not.toHaveBeenCalled();
  await using page = await show(editor(made));
  await submit(page);
  expect(post.mock.calls[0]?.[1]).toMatchObject({ body: idea, creative: { kind: "ideas" } });
  await act(() => page.box().onBody(idea));
  await submit(page);
  expect(post.mock.calls[1]?.[1].body).toBe(idea);
  expect(post.mock.calls[1]?.[1].creative).toBeUndefined();
  expect(upload).toHaveBeenCalledTimes(1);
});

test("editing a restored message drops its stage and key even if the words are changed back", async () => {
  using post = failFirstPost();
  await startIdeas();
  await using page = await show(editor(made));
  expect(page.box().body).toBe(idea);
  await act(() => page.box().onBody("A different opening"));
  await act(() => page.box().onBody(idea));
  await submit(page);
  const [first, edited] = post.mock.calls.map(([, input]) => input);
  expect(edited?.body).toBe(idea);
  expect(edited?.creative).toBeUndefined();
  expect(edited?.requestKey).not.toBe(first?.requestKey);
});

test("changing the model and switching agents keeps the restored ideas stage", async () => {
  using post = failFirstPost();
  await startIdeas();
  await using page = await show(editor(made));
  const pick = { model: "gpt-custom", effort: "low" };
  await act(() => page.box().onPick("codex", pick));
  expect(page.box().picks.codex).toEqual(pick);
  await act(() => page.box().onPick("claude", { model: "sonnet" }));
  await submit(page);
  expect(post.mock.calls[1]?.[1]).toMatchObject({
    body: idea,
    agent: "claude",
    model: "sonnet",
    creative: { kind: "ideas" },
  });
});

test("asking for two versions turns a restored ideas request into a valid direct edit", async () => {
  using post = failFirstPost();
  await startIdeas();
  await using page = await show(editor(made));
  await act(() => page.box().onVersions(2));
  await submit(page);
  const retry = Schema.decodeUnknownSync(FeedbackInput)(post.mock.calls[1]?.[1]);
  expect(retry).toMatchObject({ body: idea, variants: 2 });
  expect(retry.creative).toBeUndefined();
});

test.each(["at handoff", "after a workspace reload"])(
  "an item with another request %s no longer sends a first planning stage",
  async (when) => {
    using post = failFirstPost();
    const entry: Feedback = { id: "other", at: "1", author: "user", status: "open", body: "Cut" };
    const requested = { ...made, doc: { ...made.doc, feedback: [entry] } };
    const session = new EditorSession();
    await startIdeas();
    await using page = await show(editor(when === "at handoff" ? requested : made, session));

    if (when === "after a workspace reload") {
      expect(page.box().body).toBe(idea);
      await act(() => session.clearView());
      await page.update(editor(requested, session));
    }

    await submit(page);
    const retry = post.mock.calls[1]?.[1];
    expect(retry?.body).toBe(idea);
    expect(retry?.creative).toBeUndefined();
  },
);

test("remounting the composer keeps the restored model, effort and key on an unchanged retry", async () => {
  using post = failFirstPost();
  const pick = { model: "sonnet", effort: "high" };
  await startIdeas({ agent: "claude", settings: pick });
  const view = editor(made);
  await using page = await show(view);
  await page.update(null);
  await page.update(view);
  await submit(page);
  const [first, retry] = post.mock.calls.map(([, input]) => input);
  expect(first?.requestKey).toBeString();
  expect(retry).toMatchObject({ ...pick, body: idea, requestKey: first?.requestKey });
});

test("a planning retry with uploaded footage still omits media and reuses the first key", async () => {
  const footage = new File(["frames"], "clip.mp4", { type: "video/mp4" });
  const media = { name: footage.name, kind: "video" as const, size: footage.size, mtime: 1 };
  const item = { ...made, media: [media] };
  using upload = spyOn(api, "uploadMedia").mockResolvedValue(item);

  using post = failFirstPost(item);
  await startIdeas({ footage });
  await using page = await show(editor(item));
  await submit(page);
  expect(upload).toHaveBeenCalledTimes(1);
  const [first, retry] = post.mock.calls.map(([, input]) => input);
  expect(first?.requestKey).toBeString();
  expect(retry?.media).toBeUndefined();
  expect(retry).toMatchObject({ creative: { kind: "ideas" }, requestKey: first?.requestKey });
});

test("a lost response leaves chat empty when the item already records the first request key", async () => {
  using post = spyOn(api, "requestEdit").mockRejectedValue(new Error("Lost response"));

  using upload = spyOn(api, "uploadReferences").mockResolvedValue({
    item: withNotes,
    added: [reference.path],
  });

  await startIdeas({
    plan: { message: "Two cuts", creative: undefined, planning: false },
    versions: 2,
    pointers: [recap],
    uploads: [notes],
  });
  const requestKey = post.mock.calls[0]?.[1].requestKey;
  expect(requestKey).toBeString();
  expect(upload).toHaveBeenCalledTimes(1);

  const entry: Feedback = {
    id: "seen",
    at: "1",
    author: "user",
    status: "open",
    body: "Two cuts",
    requestKey,
  };

  await using page = await show(editor({ ...withNotes, doc: { ...made.doc, feedback: [entry] } }));
  const box = page.box();
  expect([
    box.body,
    box.agent,
    box.picks.codex,
    box.versions,
    box.chips === null,
    box.pointerInput?.pointers,
  ]).toEqual(["", "claude", { model: "gpt-5", effort: "medium" }, 1, true, []]);
});

test("empty first settings override loaded defaults only for the retry and leave preferences intact", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  const stored = new Map([
    ["cutfac.model.codex", "gpt-custom"],
    ["cutfac.effort.codex", "low"],
  ]);

  Object.assign(globalThis, {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
  });

  try {
    using post = failFirstPost();
    await startIdeas({ settings: {} });
    await using page = await show(editor(made));
    expect(post).toHaveBeenCalledTimes(1);
    expect([page.box().agent, page.box().picks.codex]).toEqual(["codex", {}]);
    expect([stored.get("cutfac.model.codex"), stored.get("cutfac.effort.codex")]).toEqual([
      "gpt-custom",
      "low",
    ]);
    await submit(page);
    expect(post.mock.calls[1]?.[1]).toEqual(post.mock.calls[0]?.[1]);
    expect(page.box().picks.codex).toEqual({ model: "gpt-custom", effort: "low" });
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("a handoff to a typed draft adds only pointers, not the first request's references or settings", async () => {
  const pending = Promise.withResolvers<EditReceipt>();

  using upload = spyOn(api, "uploadReferences").mockResolvedValue({
    item: withNotes,
    added: [reference.path],
  });

  using post = spyOn(api, "requestEdit").mockImplementation(() => pending.promise);
  const sending = startIdeas({ pointers: [recap], uploads: [notes] });
  await settle();
  expect(upload).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0]?.[1].attachments).toEqual([reference.path]);
  await using page = await show(editor(withNotes));
  const own = { model: "sonnet", effort: "low" };
  await act(() => {
    page.box().onBody("My new draft");
    page.box().onPick("claude", own);
    page.box().onVersions(3);
  });
  await act(async () => {
    pending.reject(new Error("Offline"));
    await sending;
  });
  const box = page.box();
  expect([
    box.body,
    box.agent,
    box.picks[box.agent],
    box.versions,
    box.pointerInput?.pointers,
  ]).toEqual(["My new draft", "claude", own, 3, [recap]]);
  expect(box.chips === null).toBe(true);
});

test("a prompt copy error after acceptance does not retain the accepted request key", async () => {
  using post = spyOn(api, "requestEdit")
    .mockResolvedValueOnce({ ...receipt, sent: "queue" })
    .mockResolvedValue(receipt);

  using prompt = spyOn(api, "editPrompt");
  prompt.mockImplementationOnce(() => {
    throw new Error("Copy failed");
  });
  const input = { body: "Copy this prompt", agent: "queue" } as const;
  await expect(sendRequest(made, input, noop, noop)).rejects.toThrow("Copy failed");
  await sendRequest(made, input, noop, noop);
  const [first, next] = post.mock.calls.map(([, request]) => request.requestKey);
  expect(next).toBeString();
  expect(next).not.toBe(first);
});
