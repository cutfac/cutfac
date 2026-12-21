import { expect, test } from "bun:test";

import { Option } from "effect";

import {
  canvasBlocked,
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

test("copy and cut leave selected chat text and unfocused documents to the browser", () => {
  const copy = { editable: false, focus: "pane", copying: true } as const;
  expect(canvasBlocked(copy)).toBe(false);
  expect(canvasBlocked({ ...copy, textSelected: true })).toBe(true);
  expect(canvasBlocked({ ...copy, focus: "body" })).toBe(true);
  expect(canvasBlocked({ ...copy, focus: "outside" })).toBe(true);
  expect(canvasBlocked({ ...copy, focus: "control", editable: true })).toBe(true);
});

test("canvas tools follow the physical keys with a Korean input source", () => {
  for (const [letter, korean, digit, tool] of [
    ["V", "ㅍ", "1", "select"],
    ["H", "ㅗ", "", "pan"],
    ["N", "ㅜ", "", "note"],
    ["R", "ㄱ", "2", "rect"],
    ["O", "ㅐ", "4", "ellipse"],
    ["A", "ㅁ", "5", "arrow"],
    ["L", "ㅣ", "6", "line"],
    ["T", "ㅅ", "8", "text"],
    ["Q", "ㅂ", "", "lock"],
  ] as const) {
    expect(press(`Key${letter}`, korean)).toEqual(Option.some(tool));

    if (digit) {
      expect(press(`Digit${digit}`, digit)).toEqual(Option.some(tool));
      expect(press(`Numpad${digit}`, digit)).toEqual(Option.some(tool));
    }
  }

  for (const key of "DPXEFKB3790") {
    expect(press(`${/\d/.test(key) ? "Digit" : "Key"}${key}`, key)).toEqual(Option.none());
  }
});

test("typing, composition and system shortcuts never add a note", () => {
  for (const flag of ["editable", "isComposing", "metaKey", "ctrlKey", "altKey"]) {
    expect(press("KeyN", "n", { [flag]: true })).toEqual(Option.none());
  }
});

test("a text field, IME confirmation, modal, or live gesture must not lose the selection to Delete", () => {
  expect(press("Delete", "Delete")).toEqual(Option.some("delete"));
  expect(press("Delete", "Delete", { shiftKey: true })).toEqual(Option.some("delete"));
  expect(press("Backspace", "Backspace", { shiftKey: true })).toEqual(Option.some("delete"));

  for (const flag of [
    "editable",
    "isComposing",
    "defaultPrevented",
    "overlay",
    "gesture",
    "editing",
  ]) {
    expect(press("Delete", "Delete", { [flag]: true })).toEqual(Option.none());
  }

  expect(press("Backspace", "Backspace", { keyCode: 229 })).toEqual(Option.none());
  expect(canvasSpacePan(input("Space", " ", { keyCode: 229 }))).toBe(false);
});

const escape = (state: Partial<ShortcutKey>) => press("Escape", "Escape", state);

test("Escape leaves gestures and text alone, otherwise returns to Select and deselects in one step", () => {
  expect(escape({ drawing: true, gesture: true })).toEqual(Option.none());
  expect(escape({ drawing: true, editing: true })).toEqual(Option.none());
  expect(escape({ drawing: true })).toEqual(Option.some("select"));
  expect(escape({})).toEqual(Option.none());
});

test("Select All belongs to the focused canvas pane, not textareas, IME or overlays", () => {
  const select = input("KeyA", "ㅁ", { focus: "pane", metaKey: true });
  expect(canvasShortcut(select)).toEqual(Option.some("selectAll"));
  expect(canvasShortcut({ ...select, metaKey: false, ctrlKey: true })).toEqual(
    Option.some("selectAll"),
  );
  expect(canvasShortcut({ ...select, editable: true })).toEqual(Option.none());
  expect(canvasShortcut({ ...select, isComposing: true })).toEqual(Option.none());
  expect(canvasShortcut({ ...select, keyCode: 229 })).toEqual(Option.none());
  expect(canvasShortcut({ ...select, overlay: true })).toEqual(Option.none());

  for (const focus of ["body", "canvas", "control", "outside"] as const)
    expect(canvasShortcut({ ...select, focus })).toEqual(Option.none());
});

test("modifiers disambiguate editing, color and snapping without taking desktop navigation", () => {
  expect(press("KeyD", "ㅇ", { metaKey: true })).toEqual(Option.some("duplicate"));
  expect(press("KeyS", "ㄴ", { altKey: true })).toEqual(Option.some("snapping"));
  expect(press("KeyS", "ㄴ")).toEqual(Option.some("stroke"));
  expect(press("KeyG", "ㅎ")).toEqual(Option.some("fill"));
  expect(press("Slash", "?", { shiftKey: true })).toEqual(Option.some("help"));
  expect(press("Enter", "Enter")).toEqual(Option.some("editText"));
  expect(press("ArrowLeft", "ArrowLeft", { shiftKey: true })).toEqual(Option.some({ x: -5, y: 0 }));
  expect(press("ArrowDown", "ArrowDown")).toEqual(Option.some({ x: 0, y: 1 }));
  expect(press("ArrowLeft", "ArrowLeft", { altKey: true })).toEqual(Option.none());
  expect(press("BracketRight", "]", { metaKey: true })).toEqual(Option.none());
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
  expect(press("Digit1", "1")).toEqual(Option.some("select"));
  expect(press("Digit4", "$", { shiftKey: true })).toEqual(Option.none());
});

test("zoom accepts the unshifted equals key as well as plus and minus", () => {
  expect(press("Equal", "=")).toEqual(Option.some("zoomIn"));
  expect(press("Equal", "+", { shiftKey: true })).toEqual(Option.some("zoomIn"));
  expect(press("Minus", "-")).toEqual(Option.some("zoomOut"));
  expect(press("NumpadSubtract", "−")).toEqual(Option.some("zoomOut"));
});
