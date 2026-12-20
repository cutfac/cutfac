import { afterAll, afterEach, expect, spyOn, test } from "bun:test";

import { Option } from "effect";
import {
  act,
  createElement,
  createRef,
  Fragment,
  isValidElement,
  type ComponentProps,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";

import type { EditInput, EditReceipt, ItemDetail, ItemPointer } from "../web/src/api.ts";
import type { DroppedFile } from "../web/src/components/ui/dropzone.tsx";
import { en } from "../web/src/i18n/en.tsx";
import { ko } from "../web/src/i18n/ko.tsx";
import { EditorContext } from "../web/src/lib/editor-context.ts";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import { heldDraft, holdDraft, takeDrafts } from "../web/src/lib/newVideo.ts";
import { NO_TARGET } from "../web/src/lib/target.ts";
import { episode } from "./editorTabsSupport.ts";
import { FakeNode, fakeDocument } from "./fakeDom.ts";

const globals = [
  "window",
  "location",
  "document",
  "Element",
  "HTMLElement",
  "IS_REACT_ACT_ENVIRONMENT",
].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);

const languages = Object.getOwnPropertyDescriptor(navigator, "languages");

const opened: string[] = [];

const place = {
  search: "?api=http://cutfac.test",
  hash: "#/new",
  replace(url: string) {
    opened.push(url);
    place.hash = url;
  },
};

await import("sonner");

Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  window: {
    HTMLIFrameElement: EventTarget,
    HTMLElement: FakeNode,
    addEventListener() {},
    removeEventListener() {},
  },
  location: place,
  document: fakeDocument,
  Element: FakeNode,
  HTMLElement: FakeNode,
});

Object.assign(navigator, { languages: ["en"] });

const { api } = await import("../web/src/api.ts");

const i18n = await import("../web/src/i18n/index.ts");

const boxes = await import("../web/src/components/editor/composer-box.tsx");

const firstIdeas = await import("../web/src/components/first-ideas.tsx");

const dropzones = await import("../web/src/components/ui/dropzone.tsx");

const { useHashRoute } = await import("../web/src/hooks.ts");

const { openNewVideo } = await import("../web/src/lib/firstVideo.ts");

const { Composer, editInput, sendRequest } =
  await import("../web/src/components/editor/composer.tsx");

const { NewVideo } = await import("../web/src/views/NewVideo.tsx");

afterEach(() => {
  takeDrafts(() => {})();
  place.hash = "#/new";
  opened.length = 0;
});

afterAll(() => {
  for (const [key, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }

  if (languages) Object.defineProperty(navigator, "languages", languages);
  else Reflect.deleteProperty(navigator, "languages");
});

type BoxProps = ComponentProps<typeof boxes.ComposerBox>;

type ZoneProps = ComponentProps<typeof dropzones.Dropzone>;

const item = episode("video");

const made = episode("new-video");

const noop = () => {};

const teaser = (created?: string): ItemPointer => ({
  kind: "item",
  item: created === undefined ? { id: "teaser" } : { id: "teaser", created },
});

const recap: ItemPointer = { kind: "item", item: { id: "recap", created: "2026-11-03" } };

const outro: ItemPointer = { kind: "item", item: { id: "outro" } };

const receipt: EditReceipt = { item, sent: "claude", feedbackId: "new", warnings: [] };

const settle = () => act(() => new Promise<void>((resolve) => setImmediate(resolve)));

/** Render `view` with the composer box and file area replaced by probes that hand out their props. */
async function show(view: ReactNode) {
  let props: BoxProps | undefined;
  let zone: ZoneProps | undefined;
  const box = spyOn(boxes, "ComposerBox");
  const chips = spyOn(firstIdeas, "FirstIdeaChips");
  const files = spyOn(dropzones, "Dropzone");
  const agents = spyOn(api, "agents").mockResolvedValue([]);

  box.mockImplementation((shown) => {
    props = shown;

    return createElement(Fragment);
  });
  files.mockImplementation((shown) => {
    zone = shown;

    return createElement(Fragment, null, shown.children);
  });
  chips.mockImplementation(() => createElement(Fragment));

  const container: Pick<HTMLElement, "nodeType" | "tagName"> = new FakeNode("div");

  // SAFETY: A host with only the DOM operations these views use, not a browser document.
  const root = createRoot(container as HTMLElement);

  const update = (next: ReactNode) => act(() => root.render(next));

  await update(view);

  return {
    box: () => props!,
    drop: (dropped: DroppedFile[]) => act(() => zone!.onFiles(dropped)),
    update,
    [Symbol.asyncDispose]: async () => {
      await act(() => root.unmount());
      box.mockRestore();
      chips.mockRestore();
      files.mockRestore();
      agents.mockRestore();
    },
  };
}

/** The chat composer of `item`, answering the agent's question or not. */
function composerFor(session: EditorSession) {
  const refs = {
    reuse: createRef<(text: string) => void>(),
    inputRef: createRef<HTMLTextAreaElement>(),
  };

  return (answering: boolean) =>
    createElement(
      EditorContext,
      { value: session },
      createElement(Composer, {
        ...refs,
        item,
        media: undefined,
        hasContent: true,
        target: NO_TARGET,
        statuses: undefined,
        agent: "claude",
        picks: { claude: {}, codex: {}, opencode: {}, queue: {} },
        onPick: noop,
        running: false,
        steering: false,
        prompt: { answering, suggestion: Option.none() },
        files: { paths: [], uploading: 0, add: noop, attach: noop, detach: noop, clear: noop },
        onItem: noop,
        onRun: noop,
        onClearTarget: noop,
        onStop: noop,
      }),
    );
}

/** The videos shown in `chips` that can't be taken off, with the props they are shown with. */
function fixedPointers(chips: ReactNode): unknown[] {
  if (Array.isArray(chips)) return chips.flatMap(fixedPointers);

  if (!isValidElement<{ children?: ReactNode; pointers?: unknown }>(chips)) return [];
  const { children, ...props } = chips.props;

  return props.pointers === undefined ? fixedPointers(children) : [props];
}

/** New video where the app shows it: on the New video route, which the hash decides. */
function Routed() {
  const [view] = useHashRoute();

  return view === "new" ? createElement(NewVideo, { defaultAgent: "claude" }) : null;
}

const hashChange = () => act(() => void dispatchEvent(new Event("hashchange")));

const ask = (pointers: ItemPointer[]): EditInput => ({
  body: "Match the pacing of these",
  agent: "claude",
  delivery: "queue",
  pointers,
});

test("request keys follow which videos a request points at; an identical failed send keeps its key", async () => {
  using post = spyOn(api, "requestEdit").mockRejectedValue(new Error("Offline"));

  const sent = [
    [teaser("2026-11-01")],
    [teaser("2026-11-01")],
    [teaser("2026-12-01")],
    [teaser()],
    [recap, teaser("2026-11-01")],
    [teaser("2026-11-01"), recap],
  ];

  for (const pointers of sent)
    await expect(sendRequest(item, ask(pointers), noop, noop)).rejects.toThrow("Offline");

  const keys = post.mock.calls.map(([, input]) => input.requestKey);

  expect(keys[0]).toBeString();
  expect(keys[1]).toBe(keys[0]);
  expect(new Set(keys).size).toBe(5);
});

test("a request pointing at another video waits for the run instead of steering it", () => {
  const range = { start: 1, end: 2 };

  const steered = editInput("Brighter", "claude", {}, undefined, range, 1, [], "steer", "rev-1");

  const pointed = editInput(
    "Like the teaser",
    "claude",
    {},
    undefined,
    range,
    1,
    [],
    "steer",
    "rev-1",
    [teaser("2026-11-01")],
  );

  expect([steered.delivery, steered.pointers]).toEqual(["steer", undefined]);
  expect(pointed).toMatchObject({
    delivery: "queue",
    pointers: [teaser("2026-11-01")],
    timecode: 1,
    end: 2,
    revision: "rev-1",
  });
});

test("a failed chat send keeps the attached videos; a later success clears only the ones it took", async () => {
  using words = spyOn(i18n, "useMessages");
  using post = spyOn(api, "requestEdit").mockRejectedValueOnce(new Error("Offline"));
  const session = new EditorSession();
  const first = { token: "first", pointer: teaser("2026-11-01") };
  const later = { token: "later", pointer: recap };

  words.mockReturnValue(en);
  session.rememberItem(item);
  session.set("message", "Use this pacing");
  session.set("pointers", [first]);

  await using view = await show(composerFor(session)(false));

  await act(() => view.box().onSend("steer"));
  await settle();
  expect(session.get("pointers")).toEqual([first]);

  const pending = Promise.withResolvers<EditReceipt>();
  post.mockImplementationOnce(() => pending.promise);
  await act(() => view.box().onSend("steer"));
  await act(() => session.set("pointers", (current) => [...current, later]));
  await act(async () => pending.resolve(receipt));
  await settle();

  expect(post.mock.calls.map(([, input]) => [input.pointers, input.delivery])).toEqual([
    [[first.pointer], "queue"],
    [[first.pointer], "queue"],
  ]);
  expect(session.get("pointers")).toEqual([later]);
});

test("an answer to the agent's question goes without the attached videos, which wait for the next request", async () => {
  using words = spyOn(i18n, "useMessages");
  using post = spyOn(api, "requestEdit").mockResolvedValue(receipt);
  const session = new EditorSession();
  const attached = { token: "first", pointer: teaser("2026-11-01") };
  const composer = composerFor(session);

  words.mockReturnValue(en);
  session.rememberItem(item);
  session.set("message", "Yes, keep the intro");
  session.set("pointers", [attached]);
  await using view = await show(composer(true));

  expect(view.box().pointerInput).toBeUndefined();
  await act(() => view.box().onSend("steer"));
  await settle();

  expect(post.mock.calls.map(([, input]) => [input.pointers, input.delivery])).toEqual([
    [undefined, "steer"],
  ]);
  expect(session.get("pointers")).toEqual([attached]);

  await view.update(composer(false));
  expect(view.box().pointerInput?.pointers).toEqual([attached.pointer]);
});

for (const [locale, messages] of [
  ["en", en],
  ["ko", ko],
] as const) {
  test(`New video makes nothing when a video is attached, then sends it as a request for ideas (${locale})`, async () => {
    using words = spyOn(i18n, "useMessages");
    using network = spyOn(globalThis, "fetch");
    using create = spyOn(api, "createItem").mockResolvedValue(made);
    using post = spyOn(api, "requestEdit").mockResolvedValue({ ...receipt, item: made });

    words.mockReturnValue(messages);
    opened.length = 0;
    await using page = await show(createElement(NewVideo, { defaultAgent: "claude" }));

    await act(() => page.box().pointerInput?.onAdd(teaser("2026-11-01")));
    expect(page.box().pointerInput?.pointers).toEqual([teaser("2026-11-01")]);
    expect(page.box().ready).toBe(true);
    expect([create, post, network].map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0]);

    await act(() => page.box().onSend("steer"));
    await settle();

    expect(create.mock.calls).toEqual([[{ title: messages.story.title }]]);
    expect(network).not.toHaveBeenCalled();
    expect(post.mock.calls.map(([id, input]) => [id, input])).toMatchObject([
      [
        "new-video",
        {
          body: messages.creative.fromFiles,
          creative: { kind: "ideas" },
          pointers: [teaser("2026-11-01")],
          requestKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
        },
      ],
    ]);
    expect(opened).toEqual(["#/item/new-video"]);
  });
}

test("a video attached to a New video made straight from footage keeps it direct, with the footage and versions", async () => {
  using words = spyOn(i18n, "useMessages");
  const clip = { kind: "video", name: "clip.mp4", size: 6, mtime: 1 } as const;
  const filmed = { ...made, media: [clip] };
  const footage = new File(["frames"], "clip.mp4", { type: "video/mp4" });
  const text = "Cut this to fifteen seconds";
  using create = spyOn(api, "createItem").mockResolvedValue(made);
  using upload = spyOn(api, "uploadMedia").mockResolvedValue(filmed);
  using post = spyOn(api, "requestEdit").mockResolvedValue({ ...receipt, item: filmed });

  words.mockReturnValue(en);
  await using page = await show(createElement(NewVideo, { defaultAgent: "claude" }));

  await page.drop([{ file: footage, path: "clip.mp4" }]);
  await act(() => {
    page.box().onBody(text);
    page.box().onVersions(2);
    page.box().pointerInput?.onAdd(recap);
  });
  expect([page.box().planning, page.box().pointerInput?.pointers]).toEqual([false, [recap]]);

  await act(() => page.box().onSend("steer"));
  await settle();

  expect([create.mock.calls.length, upload.mock.calls]).toEqual([1, [["new-video", footage]]]);
  expect(post.mock.calls[0]?.[1].creative).toBeUndefined();
  expect(post.mock.calls[0]?.[1]).toMatchObject({
    body: text,
    media: "clip.mp4",
    variants: 2,
    pointers: [recap],
  });
});

for (const outcome of ["opened", "asked for again before it opened", "not made"] as const) {
  test(`videos attached while a new video is being made wait for the next one: ${outcome}`, async () => {
    using words = spyOn(i18n, "useMessages");
    const making = Promise.withResolvers<ItemDetail>();
    using create = spyOn(api, "createItem").mockImplementation(() => making.promise);
    using post = spyOn(api, "requestEdit").mockResolvedValue({ ...receipt, item: made });

    words.mockReturnValue(en);
    await using page = await show(createElement(Routed));

    await act(() => page.box().pointerInput?.onAdd(teaser()));
    expect(page.box().pointerInput?.pointers).toEqual([teaser()]);
    await act(() => page.box().onSend("steer"));
    await act(() => holdDraft({ pointers: [outro] }));

    expect([page.box().pointerInput, fixedPointers(page.box().chips)]).toEqual([
      undefined,
      [{ pointers: [teaser()] }],
    ]);
    expect(heldDraft().pointers).toEqual([outro]);

    await act(async () =>
      outcome === "not made" ? making.reject(new Error("Offline")) : making.resolve(made),
    );
    await settle();
    expect(create).toHaveBeenCalledTimes(1);

    if (outcome === "not made") {
      expect(post).not.toHaveBeenCalled();
      expect([page.box().pointerInput?.pointers, heldDraft()]).toEqual([[teaser(), outro], {}]);

      return;
    }

    expect([opened, post.mock.calls.map(([, input]) => input.pointers)]).toEqual([
      ["#/item/new-video"],
      [[teaser()]],
    ]);

    if (outcome === "opened") {
      await hashChange();
      expect(heldDraft().pointers).toEqual([outro]);

      return;
    }

    openNewVideo({ pointers: [recap] });
    await hashChange();
    await hashChange();

    const fresh = page.box();

    expect([fresh.sending, fresh.body, fresh.pointerInput?.pointers, heldDraft()]).toEqual([
      false,
      "",
      [outro, recap],
      {},
    ]);
    expect(post).toHaveBeenCalledTimes(1);
  });
}
