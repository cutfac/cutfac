import { spyOn } from "bun:test";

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

import type { EditInput, EditReceipt, ItemPointer } from "../web/src/api.ts";
import type { DroppedFile } from "../web/src/components/ui/dropzone.tsx";
import { EditorContext } from "../web/src/lib/editor-context.ts";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import { takeDrafts } from "../web/src/lib/newVideo.ts";
import { NO_TARGET } from "../web/src/lib/target.ts";
import { episode } from "./editorTabsSupport.ts";
import { FakeNode, fakeDocument } from "./fakeDom.ts";

const requestGlobals = [
  "window",
  "location",
  "document",
  "Element",
  "HTMLElement",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

let savedGlobals: ReadonlyArray<readonly [string, PropertyDescriptor | undefined]> | undefined;

let savedLanguages: PropertyDescriptor | undefined;

export const opened: string[] = [];

const place = {
  search: "?api=http://cutfac.test",
  hash: "#/new",
  replace(url: string) {
    opened.push(url);
    place.hash = url;
  },
};

await import("sonner");

export function applyPointerRequestEnv() {
  if (savedGlobals === undefined) {
    savedGlobals = requestGlobals.map(
      (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
    );
    savedLanguages = Object.getOwnPropertyDescriptor(navigator, "languages");
  }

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
}

applyPointerRequestEnv();

export const { api } = await import("../web/src/api.ts");

export const i18n = await import("../web/src/i18n/index.ts");

export const frameUploads = await import("../web/src/api/pointer-frames.ts");

export const { MAX_FRAMES, frameUrl, holdFrame, pinFrames, releaseFrame } =
  await import("../web/src/lib/pointer-frames.ts");

export const { takeHandedPointers } = await import("../web/src/lib/pointer-handoff.ts");

/** What capturing a frame gives once the canvas painted it. */
export const captured = () => Promise.resolve(Option.some(new Blob(["jpeg"])));

export const staged = "f".repeat(32);

export const { PendingPointers } =
  await import("../web/src/components/editor/pending-pointers.tsx");

const boxes = await import("../web/src/components/editor/composer-box.tsx");

const firstIdeas = await import("../web/src/components/first-ideas.tsx");

const dropzones = await import("../web/src/components/ui/dropzone.tsx");

const { useHashRoute } = await import("../web/src/hooks.ts");

export const { openNewVideo } = await import("../web/src/lib/firstVideo.ts");

export const { Composer, editInput, sendRequest } =
  await import("../web/src/components/editor/composer.tsx");

export const { NewVideo } = await import("../web/src/views/NewVideo.tsx");

export function resetPointerRequests() {
  takeDrafts(() => {})();
  place.hash = "#/new";
  opened.length = 0;
}

export function restorePointerRequestEnv() {
  for (const [key, descriptor] of savedGlobals ?? []) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }

  if (savedLanguages) Object.defineProperty(navigator, "languages", savedLanguages);
  else Reflect.deleteProperty(navigator, "languages");

  savedGlobals = undefined;
  savedLanguages = undefined;
}

type BoxProps = ComponentProps<typeof boxes.ComposerBox>;

type ZoneProps = ComponentProps<typeof dropzones.Dropzone>;

export const item = episode("video");

export const made = episode("new-video");

export const noop = () => {};

export const teaser = (created?: string): ItemPointer => ({
  kind: "item",
  item: created === undefined ? { id: "teaser" } : { id: "teaser", created },
});

/** A part of the teaser, 3–5 s unless `at` says otherwise. */
export const teaserPart = (
  key: string,
  at: Omit<NonNullable<ItemPointer["part"]>, "key" | "revision"> = { timecode: 3, end: 5 },
): ItemPointer => ({ ...teaser("2026-11-01"), part: { key, revision: "rev-b", ...at } });

export const recap: ItemPointer = { kind: "item", item: { id: "recap", created: "2026-11-03" } };

export const outro: ItemPointer = { kind: "item", item: { id: "outro" } };

export const receipt: EditReceipt = { item, sent: "claude", feedbackId: "new", warnings: [] };

export const settle = () => act(() => new Promise<void>((resolve) => setImmediate(resolve)));

/** Text nodes come from `fakeDocument.createTextNode`, which gives them a `nodeValue`. */
const textOf = (node: FakeNode & { nodeValue?: string }): string =>
  node.nodeType === 3
    ? (node.nodeValue ?? "")
    : node.textContent + node.childNodes.map(textOf).join("");

/** What each node names itself on hover, in order, for views built from one chip per entry. */
const titlesOf = (node: FakeNode): string[] => [
  ...(node.attributes.has("title") ? [node.attributes.get("title")!] : []),
  ...node.childNodes.flatMap(titlesOf),
];

/** Render `view` with the composer box and file area replaced by probes that hand out their props. */
export async function show(view: ReactNode) {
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

  const container = new FakeNode("div");
  const host: Pick<HTMLElement, "nodeType" | "tagName"> = container;

  // SAFETY: A host with only the DOM operations these views use, not a browser document.
  const root = createRoot(host as HTMLElement);

  const update = (next: ReactNode) => act(() => root.render(next));

  await update(view);

  return {
    /** The words on screen, in order. */
    text: () => textOf(container),
    /** The name each chip on screen carries, in order. */
    titles: () => titlesOf(container),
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
export function composerFor(session: EditorSession) {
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
        picks: { claude: {}, codex: {}, opencode: {}, antigravity: {}, queue: {} },
        onPick: noop,
        running: false,
        steering: false,
        prompt: { answering, suggestion: Option.none() },
        files: { paths: [], uploading: 0, add: noop, attach: noop, detach: noop, clear: noop },
        onRun: noop,
        onClearTarget: noop,
        onStop: noop,
      }),
    );
}

/** The videos shown in `chips` that can't be taken off, with the props they are shown with. */
export function fixedPointers(chips: ReactNode): unknown[] {
  if (Array.isArray(chips)) return chips.flatMap(fixedPointers);

  if (!isValidElement<{ children?: ReactNode; pointers?: unknown }>(chips)) return [];
  const { children, ...props } = chips.props;

  return props.pointers === undefined ? fixedPointers(children) : [props];
}

/** New video where the app shows it: on the New video route, which the hash decides. */
export function Routed() {
  const [view] = useHashRoute();

  return view === "new" ? createElement(NewVideo, { defaultAgent: "claude" }) : null;
}

export const hashChange = () => act(() => void dispatchEvent(new Event("hashchange")));

export const ask = (pointers: ItemPointer[]): EditInput => ({
  body: "Match the pacing of these",
  agent: "claude",
  delivery: "queue",
  pointers,
});
