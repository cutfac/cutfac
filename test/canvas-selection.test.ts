import { expect, test } from "bun:test";

import {
  marqueeSelection,
  ROW_HEADER,
  rowSize,
  type ActiveRowSelection,
  type CanvasBox,
} from "../web/src/components/editor/canvas-board.ts";
import {
  filterCanvasIds,
  leadsPage,
  pageFeedback,
  releaseRequestKey,
  requestFingerprint,
  requestKeyFor,
  selectionChip,
  selectionCounts,
} from "../web/src/components/editor/canvas-data.ts";
import { canvasEn } from "../web/src/i18n/canvas-en.ts";
import { canvasKo } from "../web/src/i18n/canvas-ko.ts";

const note = (id: string, x: number, y: number): CanvasBox => ({
  id,
  kind: "note",
  x,
  y,
  width: 240,
  height: 176,
});

const row = (id: string, x: number, y: number, count: number): CanvasBox => ({
  id,
  kind: "row",
  x,
  y,
  ...rowSize(count),
});

test("marquee picks free items by their center and rows only when fully inside", () => {
  const boxes = [note("note", 0, 0), row("row", 500, 0, 2)];

  expect(marqueeSelection({ x: 0, y: 0, width: 80, height: 80 }, boxes, undefined).items).toEqual(
    [],
  );
  expect(marqueeSelection({ x: 0, y: 0, width: 130, height: 100 }, boxes, undefined).items).toEqual(
    ["note"],
  );

  expect(
    marqueeSelection({ x: 500, y: 0, width: 300, height: 300 }, boxes, undefined).items,
  ).toEqual([]);
  expect(marqueeSelection({ x: 500, y: 0, ...rowSize(2) }, boxes, undefined).items).toEqual([
    "row",
  ]);
});

test("marquee marks an active row as a row item only when the whole row is inside", () => {
  const active: ActiveRowSelection = { id: "row", x: 0, y: 0, count: 2 };
  const boxes = [row("row", 0, 0, 2), note("note", 700, 0)];
  const partialBox = { x: 0, y: ROW_HEADER, width: 120, height: 120 };

  const partial = marqueeSelection(partialBox, boxes, active);
  expect(partial.fullRow).toBe(false);
  expect(partial.items).toEqual([]);

  const fullArea = {
    x: -10,
    y: -10,
    width: rowSize(2).width + 20,
    height: rowSize(2).height + 20,
  };

  const full = marqueeSelection(fullArea, boxes, active);
  expect(full.fullRow).toBe(true);
  expect(full.items).toEqual(["row"]);

  const temp = marqueeSelection(fullArea, [note("note", 700, 0)], {
    ...active,
    id: undefined,
  });

  expect(temp.fullRow).toBe(false);
  expect(temp.items).toEqual([]);
});

test("a selection chip counts notes, references, cuts and rows in order and omits zeros", () => {
  const items = [
    { id: "n1", kind: "note" as const },
    { id: "n2", kind: "note" as const },
    { id: "n3", kind: "note" as const },
    { id: "ref", kind: "reference" as const },
    { id: "cut", kind: "cut" as const },
    { id: "row", kind: "row" as const, cuts: 1 },
  ];

  const counts = selectionCounts(
    items,
    items.map((item) => item.id),
    0,
  );

  expect(counts).toEqual({ notes: 3, references: 1, cuts: 2, rows: 1 });
  expect(selectionChip(counts, canvasEn.selection)).toBe("3 notes · 1 reference · 2 cuts · 1 row");
  expect(selectionChip(counts, canvasKo.selection)).toBe(
    "메모 3개 · 참고 자료 1개 · 컷 2개 · 줄 1개",
  );

  expect(
    selectionChip(selectionCounts([{ id: "n1", kind: "note" }], ["n1"], 0), canvasEn.selection),
  ).toBe("1 note");
});

test("a selection chip includes cuts selected in the active row", () => {
  const counts = selectionCounts([{ id: "n1", kind: "note" }], ["n1"], 2);

  expect(counts.cuts).toBe(2);
  expect(selectionChip(counts, canvasEn.selection)).toBe("1 note · 2 cuts");
});

test("request keys are reused for an identical in-flight or failed send and replaced after release", () => {
  const keys = new Map<string, string>();
  const first = requestFingerprint("item-1", { body: "hi", agent: "claude" });

  const reordered = requestFingerprint("item-1", {
    agent: "claude",
    body: "hi",
    requestKey: "old",
  });

  expect(reordered).toBe(first);
  expect(requestFingerprint("item-2", { body: "hi", agent: "claude" })).not.toBe(first);
  expect(requestFingerprint("item-1", { body: "bye", agent: "claude" })).not.toBe(first);

  let created = 0;
  const make = () => `key-${++created}`;

  expect(requestKeyFor(keys, first, make)).toBe("key-1");
  expect(requestKeyFor(keys, first, make)).toBe("key-1");
  expect(requestKeyFor(keys, reordered, make)).toBe("key-1");

  releaseRequestKey(keys, first);
  expect(requestKeyFor(keys, first, make)).toBe("key-2");
});

test("a canvas-carrying request leads the page only once it has a plan version", () => {
  const board = { id: "board", canvas: undefined, storyboard: undefined };

  const canvas = {
    id: "canvas",
    canvas: { selected: ["note"], revision: 2 },
    storyboard: undefined,
  };

  const chat = {
    id: "chat",
    canvas: { selected: [], revision: 1 },
    storyboard: undefined,
    creative: { kind: "board" as const, conversation: true },
  };

  const mixed = {
    id: "mixed",
    canvas: { selected: ["note"], revision: 1 },
    storyboard: {
      plan: {
        title: "Title",
        why: "Reason",
        shots: [{ seconds: 1, sketch: "", visual: "Visual", line: "", purpose: "Purpose" }],
      },
      selected: [1] as const,
    },
  };

  expect(leadsPage(canvas, () => false)).toBe(false);
  expect(leadsPage(canvas, () => true)).toBe(true);
  expect(leadsPage(board, () => false)).toBe(true);
  expect(leadsPage(mixed, () => false)).toBe(true);

  const skipped = pageFeedback([board, canvas, chat], undefined, []);
  expect(skipped.pick).toBeUndefined();
  expect(skipped.last).toBe(board);

  const picked = { id: "canvas", index: 0 };
  expect(pageFeedback([board, canvas], picked, []).pick).toBeUndefined();
  expect(pageFeedback([board, canvas], picked, [{ feedbackId: "canvas" }]).pick).toBe(picked);

  const chatPicked = { id: "chat", index: 0 };
  expect(pageFeedback([board, chat], chatPicked, []).pick).toBeUndefined();

  const back = { id: "board", index: 2, version: "v-board" };
  const chatWithBack = { id: "chat", index: 0, back };
  expect(pageFeedback([board, chat], chatWithBack, []).pick).toBe(back);
  expect(pageFeedback([board, chat], chatWithBack, [{ feedbackId: "chat" }]).pick).toBe(
    chatWithBack,
  );

  expect(pageFeedback([chat], chatWithBack, []).pick).toBeUndefined();
  expect(pageFeedback([board, chat], chatPicked, [{ feedbackId: "chat" }]).pick).toBe(chatPicked);

  const versioned = pageFeedback([board, canvas], undefined, [{ feedbackId: "canvas" }]);
  expect(versioned.last).toBe(canvas);
  expect(pageFeedback([board, chat], undefined, [{ feedbackId: "chat" }]).last).toBe(chat);

  const kept = { id: "board", index: 0 };
  expect(pageFeedback([board, canvas], kept, []).pick).toBe(kept);
  expect(pageFeedback([board, mixed], undefined, []).last).toBe(mixed);
});

test("canvas ids are filtered against the items still on the canvas", () => {
  const items = [{ id: "note-1" }, { id: "row-1" }, { id: "note-2" }];

  expect(filterCanvasIds(items, ["note-1", "gone", "note-2"])).toEqual(["note-1", "note-2"]);
  expect(filterCanvasIds(items, ["gone"])).toEqual([]);
});

test("the request key store keeps at most twenty entries and evicts the oldest", () => {
  const keys = new Map<string, string>();

  for (let i = 0; i < 25; i++) requestKeyFor(keys, `fp-${i}`, () => `key-${i}`);

  expect(keys.size).toBe(20);
  expect(keys.has("fp-0")).toBe(false);
  expect(keys.get("fp-24")).toBe("key-24");
  expect(requestKeyFor(keys, "fp-24", () => "other")).toBe("key-24");
  expect(keys.size).toBe(20);
});
