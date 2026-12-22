import { expect, spyOn, test } from "bun:test";

import { Option } from "effect";
import { createElement, type ReactNode } from "react";

import type { ItemPointer, ItemSummary, PointerObservation } from "../web/src/api.ts";
import { requestFingerprint } from "../web/src/components/editor/canvas-data.ts";
import { en } from "../web/src/i18n/en.tsx";
import { LiveState } from "../web/src/lib/live.ts";
import {
  addDraftPointer,
  addPointers,
  removeDraftPointer,
  requestPointers,
  type PointerDraft,
} from "../web/src/lib/pointer-draft.ts";
import { readPointerDrag, writePointerDrag } from "../web/src/lib/pointer-drag.ts";
import { testApiUrl } from "./boardApiLocation.ts";
import { renderEnglish } from "./renderEnglish.ts";

async function loadChips() {
  const window = Object.getOwnPropertyDescriptor(globalThis, "window");
  const location = Object.getOwnPropertyDescriptor(globalThis, "location");

  try {
    Object.assign(globalThis, { window: new EventTarget(), location: testApiUrl() });

    return {
      chips: await import("../web/src/components/editor/pointer-chips.tsx"),
      provider: await import("../web/src/components/item-pointer-provider.tsx"),
      hooks: await import("../web/src/hooks.ts"),
    };
  } finally {
    if (window) Object.defineProperty(globalThis, "window", window);
    else Reflect.deleteProperty(globalThis, "window");

    if (location) Object.defineProperty(globalThis, "location", location);
    else Reflect.deleteProperty(globalThis, "location");
  }
}

const { chips, provider, hooks } = await loadChips();

const video = (id: string): ItemPointer => ({ kind: "item", item: { id, created: "2026-12-01" } });

const part = (
  id: string,
  key: string,
  at: Omit<NonNullable<ItemPointer["part"]>, "key" | "revision">,
): ItemPointer => ({ ...video(id), part: { key, revision: "rev-1", ...at } });

const whole = video("b");

const range = part("b", "range", { timecode: 3, end: 5 });

const frame = part("b", "frame", { timecode: 4 });

const box = part("b", "box", { region: { x: 0.1, y: 0.2, w: 0.3, h: 0.4, at: 4 } });

test("a video and two of its parts sit side by side, each comes off alone, and five is the most", () => {
  let draft: PointerDraft = [];

  for (const [index, pointer] of [whole, range, frame, range].entries())
    draft = addDraftPointer(draft, pointer, `t${index}`);

  expect(requestPointers(draft)).toEqual([whole, range, frame]);
  expect(requestPointers(removeDraftPointer(draft, "range"))).toEqual([whole, frame]);
  expect(requestPointers(removeDraftPointer(draft, "b"))).toEqual([range, frame]);

  const full = addPointers([whole, range], [frame, box, range, video("c"), video("d")]);
  expect(full).toEqual([whole, range, frame, box, video("c")]);
  expect(addDraftPointer(draft, box, "t9")).toHaveLength(4);
});

test("a dragged part reaches the drop with its range and box", () => {
  const data = new Map<string, string>();

  const carried: Pick<
    DataTransfer,
    "effectAllowed" | "types" | "clearData" | "setData" | "getData"
  > = {
    effectAllowed: "all",
    get types() {
      return [...data.keys()];
    },
    clearData: () => data.clear(),
    setData: (type, value) => void data.set(type, value),
    getData: (type) => data.get(type) ?? "",
  };

  // SAFETY: The drag helpers read and write only these members of a DataTransfer.
  const transfer = carried as DataTransfer;

  for (const pointer of [range, box]) {
    writePointerDrag(transfer, "board", pointer);
    expect(readPointerDrag(transfer, "board")).toEqual(Option.some(pointer));
  }
});

const keyOf = (pointers: ItemPointer[]) =>
  requestFingerprint("a", { body: "Like this part", agent: "claude", pointers });

test("the same request with the same parts keeps its key; another part or a box moved makes a new one", () => {
  const staged: ItemPointer = { ...range, part: { ...range.part!, frame: "f".repeat(32) } };
  const moved = part("b", "box", { region: { x: 0.2, y: 0.2, w: 0.3, h: 0.4, at: 4 } });

  expect(keyOf([range])).toBe(keyOf([staged]));
  expect(keyOf([range, box])).toBe(keyOf([structuredClone(range), structuredClone(box)]));
  expect(
    new Set([
      keyOf([range]),
      keyOf([whole]),
      keyOf([part("b", "range", { timecode: 3, end: 6 })]),
      keyOf([part("b", "again", { timecode: 3, end: 5 })]),
      keyOf([box]),
      keyOf([moved]),
    ]).size,
  ).toBe(6);
});

const summary: ItemSummary = {
  revision: "b",
  id: "b",
  created: "2026-12-01",
  title: "Rooftop",
  dir: "items/b",
  media: [],
  status: "drafting",
  updatedAt: 1,
  requests: [],
  questions: 0,
  openFeedback: 0,
  approvals: 0,
  running: false,
};

/** `node` on a board whose videos have loaded as `summary`. */
function renderLoaded(node: ReactNode) {
  const data = [summary];
  using live = spyOn(hooks, "useLive");
  live.mockReturnValue({ data, state: LiveState.Loaded({ data }), reload() {}, setData() {} });

  return renderEnglish(createElement(provider.ItemPointerProvider, null, node));
}

const renderChips = (
  pointers: ItemPointer[],
  props: { seen?: PointerObservation[]; onRemove?: (key: string) => void },
) => renderLoaded(createElement(chips.PointerChips, { pointers, ...props }));

test("attached parts name their video and where in it: a range, a frame, or a box", () => {
  const html = renderChips([whole, range, frame, box], { onRemove() {} });

  for (const label of [
    "Rooftop",
    "Rooftop · 0:03.0–0:05.0",
    "Rooftop · 0:04.0",
    "Rooftop · box at 0:04.0",
  ])
    expect(html).toContain(`>${label}</span>`);

  expect(html.match(/aria-label="Detach /g)).toHaveLength(4);
});

test("sent parts keep the title each one was sent with and say when the video is gone", () => {
  const html = renderChips(
    [part("gone", "first", { timecode: 3, end: 5 }), part("gone", "second", { timecode: 9 })],
    {
      seen: [
        { id: "gone", title: "Old intro", key: "first" },
        { id: "gone", title: "Old intro, renamed", key: "second" },
      ],
    },
  );

  expect(html).toContain(">Old intro · 0:03.0–0:05.0</span>");
  expect(html).toContain(">Old intro, renamed · 0:09.0</span>");
  expect(html.match(new RegExp(`${en.pointers.missing}</span>`, "g"))).toHaveLength(2);
  expect(html).not.toContain("Detach");
});
