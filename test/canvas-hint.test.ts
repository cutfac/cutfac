import { expect, test } from "bun:test";

import { Option } from "effect";

import type { CanvasItem } from "../src/core/planningCanvas.ts";
import {
  canvasHint,
  hasSelectedBefore,
  rememberSelection,
  showBlankCanvasHint,
  type BlankCanvasHintInput,
} from "../web/src/lib/canvas-hint.ts";

const board = { valid: true, previewing: false, pan: false, hasRows: true };

test("the first selection retires the canvas hint even after reopening the board", () => {
  const stored = new Map<string, string>();
  const read = (key: string) => stored.get(key) ?? null;

  expect(canvasHint({ ...board, selectedBefore: hasSelectedBefore(read) })).toEqual(
    Option.some("instructions"),
  );
  rememberSelection((key, value) => stored.set(key, value));

  const reopened = { ...board, selectedBefore: hasSelectedBefore(read) };
  expect(canvasHint(reopened)).toEqual(Option.none());
  expect(canvasHint({ ...reopened, hasRows: false, pan: true })).toEqual(Option.some("panHint"));
});

test("retiring the first-use hint never suppresses preview guidance or validation errors", () => {
  const preview = { ...board, selectedBefore: true, previewing: true };
  expect(canvasHint(preview)).toEqual(Option.some("markHere"));
  expect(canvasHint({ ...preview, valid: false })).toEqual(Option.some("invalid"));
});

const items: readonly CanvasItem[] = [
  { id: "note", kind: "note", x: 0, y: 0, text: "Title" },
  { id: "reference", kind: "reference", x: 0, y: 0, path: "references/logo.png" },
  {
    id: "cut",
    kind: "cut",
    x: 0,
    y: 0,
    shot: {
      id: "shot-1",
      sketch: "open",
      visual: "Platform",
      line: "Go",
      purpose: "Opening",
      seconds: 2,
    },
  },
  { id: "rect", kind: "rect", x: 0, y: 0, w: 80, h: 60 },
  { id: "row", kind: "row", x: 0, y: 0, version: "v1" },
];

const emptyBlank: BlankCanvasHintInput = {
  blank: true,
  items: [],
  shotCount: 0,
  pan: false,
  drawing: false,
  marking: false,
  dropping: false,
  previewing: false,
  comparing: false,
};

test("the blank canvas hint shows only on a blank canvas", () => {
  expect(showBlankCanvasHint(emptyBlank)).toBe(true);
  expect(showBlankCanvasHint({ ...emptyBlank, blank: false })).toBe(false);
});

test("any canvas item or shot hides the blank canvas hint", () => {
  for (const item of items) {
    expect({
      kind: item.kind,
      shown: showBlankCanvasHint({ ...emptyBlank, items: [item] }),
    }).toEqual({ kind: item.kind, shown: false });
  }

  expect(showBlankCanvasHint({ ...emptyBlank, shotCount: 1 })).toBe(false);
});

test("any active canvas interaction hides the blank canvas hint", () => {
  for (const active of [
    { pan: true },
    { drawing: true },
    { marking: true },
    { dropping: true },
    { previewing: true },
    { comparing: true },
  ] as const) {
    expect({ active, shown: showBlankCanvasHint({ ...emptyBlank, ...active }) }).toEqual({
      active,
      shown: false,
    });
  }
});
