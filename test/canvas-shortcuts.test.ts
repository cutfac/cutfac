import { expect, test } from "bun:test";

import { Option } from "effect";

import {
  canvasShortcut,
  canvasSpacePan,
  type ShortcutKey,
} from "../web/src/lib/canvas-shortcuts.ts";

const input = (code: string, key: string, options?: Partial<ShortcutKey>): ShortcutKey => ({
  code,
  key,
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  isComposing: false,
  editable: false,
  focus: "body",
  ...options,
});

const press = (code: string, key: string, options?: Partial<ShortcutKey>) =>
  canvasShortcut(input(code, key, options));

test("Space pans from the pane or body but leaves focused controls, including shot pictures, alone", () => {
  const space = input("Space", " ");
  expect(canvasSpacePan(space)).toBe(true);
  expect(canvasSpacePan({ ...space, focus: "pane" })).toBe(true);
  expect(canvasSpacePan({ ...space, focus: "control" })).toBe(false);
  expect(canvasSpacePan({ ...space, focus: "canvas" })).toBe(false);
  expect(canvasSpacePan({ ...space, focus: "outside" })).toBe(false);
  expect(canvasSpacePan({ ...space, focus: "pane", editable: true })).toBe(false);
});

test("canvas tools follow the physical keys with a Korean input source", () => {
  expect(press("KeyV", "ㅍ")).toEqual(Option.some("select"));
  expect(press("KeyH", "ㅗ")).toEqual(Option.some("pan"));
  expect(press("KeyN", "ㅜ")).toEqual(Option.some("note"));
});

test("typing, composition and system shortcuts never add a note", () => {
  for (const flag of ["editable", "isComposing", "metaKey", "ctrlKey", "altKey"]) {
    expect(press("KeyN", "n", { [flag]: true })).toEqual(Option.none());
  }
});

test("focus on chat or title-bar controls keeps canvas tools and zoom out of the way", () => {
  expect(press("KeyN", "n", { focus: "outside" })).toEqual(Option.none());
  expect(press("Equal", "+", { focus: "outside" })).toEqual(Option.none());
  expect(press("Digit2", "@", { focus: "outside", shiftKey: true })).toEqual(Option.none());
  expect(press("KeyN", "n", { focus: "control" })).toEqual(Option.some("note"));
});

test("framing requires Shift and uses the digit positions, not the shifted characters", () => {
  expect(press("Digit1", "!", { shiftKey: true })).toEqual(Option.some("fit"));
  expect(press("Digit2", "@", { shiftKey: true })).toEqual(Option.some("fitSelection"));
  expect(press("Digit0", ")", { shiftKey: true })).toEqual(Option.some("zoom100"));
  expect(press("Digit1", "1")).toEqual(Option.none());
});

test("zoom accepts the unshifted equals key as well as plus and minus", () => {
  expect(press("Equal", "=")).toEqual(Option.some("zoomIn"));
  expect(press("Equal", "+", { shiftKey: true })).toEqual(Option.some("zoomIn"));
  expect(press("Minus", "-")).toEqual(Option.some("zoomOut"));
  expect(press("NumpadSubtract", "−")).toEqual(Option.some("zoomOut"));
});
