import { expect, test } from "bun:test";

import type { KeyboardEvent } from "react";

import type { Delivery } from "../web/src/api.ts";
import { sendEditOnEnter } from "../web/src/lib/utils.ts";

interface Press {
  readonly key: string;
  readonly shiftKey?: boolean;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

/** What a text box did with one key press. */
const outcome = (press: Press, primary: Delivery = "steer") => {
  const done: Array<string> = [];

  // SAFETY: the handler reads only these fields of a React keyboard event.
  const event = {
    key: press.key,
    shiftKey: press.shiftKey ?? false,
    metaKey: press.metaKey ?? false,
    ctrlKey: press.ctrlKey ?? false,
    keyCode: press.keyCode ?? 0,
    nativeEvent: { isComposing: press.isComposing ?? false },
    preventDefault: () => {
      done.push("prevented");
    },
  } as KeyboardEvent<HTMLElement>;

  const onKeyDown = sendEditOnEnter(
    primary,
    (mode) => done.push(mode),
    () => done.push("escaped"),
  );

  onKeyDown(event);

  return done;
};

test("Enter sends, Shift+Enter is left to the box for a new line, and Escape leaves", () => {
  expect(outcome({ key: "Enter" })).toEqual(["prevented", "steer"]);
  expect(outcome({ key: "Enter", shiftKey: true })).toEqual([]);
  expect(outcome({ key: "Escape" })).toEqual(["escaped"]);
});

test("Enter that confirms a syllable an IME is composing sends nothing", () => {
  expect(outcome({ key: "Enter", isComposing: true })).toEqual([]);
  // Safari ends a composition with a keydown that says 229 instead.
  expect(outcome({ key: "Enter", keyCode: 229 })).toEqual([]);
});

test("Command or Ctrl + Enter queues, respecting Shift and IME composition", () => {
  expect(outcome({ key: "Enter", metaKey: true })).toEqual(["prevented", "queue"]);
  expect(outcome({ key: "Enter", ctrlKey: true })).toEqual(["prevented", "queue"]);
  expect(outcome({ key: "Enter", metaKey: true, shiftKey: true })).toEqual([]);
  expect(outcome({ key: "Enter", metaKey: true, isComposing: true })).toEqual([]);
});

test("queue by default swaps both shortcuts and still leaves Shift+Enter to the editor", () => {
  expect(outcome({ key: "Enter" }, "queue")).toEqual(["prevented", "queue"]);
  expect(outcome({ key: "Enter", metaKey: true }, "queue")).toEqual(["prevented", "steer"]);
  expect(outcome({ key: "Enter", ctrlKey: true }, "queue")).toEqual(["prevented", "steer"]);
  expect(outcome({ key: "Enter", shiftKey: true }, "queue")).toEqual([]);
});
