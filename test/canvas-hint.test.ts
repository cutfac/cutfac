import { expect, test } from "bun:test";

import { Option } from "effect";

import { canvasHint, hasSelectedBefore, rememberSelection } from "../web/src/lib/canvas-hint.ts";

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
