import { expect, mock, test } from "bun:test";

import type { KeyboardEvent } from "react";

import type { Delivery } from "../web/src/api.ts";
import { composing, sendEditOnEnter, sendOnEnter } from "../web/src/lib/utils.ts";

interface Press {
  readonly key: string;
  readonly shiftKey?: boolean;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly timeStamp?: number;
}

const eventOf = (press: Press, preventDefault: () => void = () => {}) => {
  const timeStamp = press.timeStamp ?? performance.now();

  // SAFETY: a text box's handler reads only these fields of a React keyboard event.
  return {
    key: press.key,
    shiftKey: press.shiftKey ?? false,
    metaKey: press.metaKey ?? false,
    ctrlKey: press.ctrlKey ?? false,
    keyCode: press.keyCode ?? 0,
    nativeEvent: { isComposing: press.isComposing ?? false, timeStamp },
    preventDefault,
  } as KeyboardEvent<HTMLElement>;
};

/** What a text box did with one key press. */
const outcome = (press: Press, primary: Delivery = "steer") => {
  const done: Array<string> = [];

  const onKeyDown = sendEditOnEnter(
    primary,
    (mode) => done.push(mode),
    () => done.push("escaped"),
  );

  onKeyDown(eventOf(press, () => done.push("prevented")));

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

test("the Korean IME's re-sent Enter neither inserts a newline nor sends; a later Enter sends", () => {
  let sends = 0;
  const preventDefault = mock(() => {});
  const send = sendOnEnter({ onEnter: () => sends++ });
  const enter = { key: "Enter", keyCode: 13 };
  const confirm = eventOf({ key: "Enter", keyCode: 229, isComposing: true }, preventDefault);
  const { timeStamp } = confirm.nativeEvent;
  send(confirm);
  expect(sends).toBe(0);
  expect(preventDefault).not.toHaveBeenCalled();

  const replay = eventOf({ ...enter, timeStamp }, preventDefault);
  composing(replay); // ComposerBox checks the same event before passing it to sendOnEnter.
  send(replay);
  expect(sends).toBe(0);
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(outcome({ ...enter, timeStamp, shiftKey: true })).toEqual([]);
  send(eventOf({ ...enter, timeStamp: timeStamp - 1 }));
  expect(sends).toBe(0);
  send(eventOf(enter));
  expect(sends).toBe(1);

  send(eventOf({ key: "Enter", keyCode: 229 }));
  send(eventOf(enter));
  expect(sends).toBe(2);
});

test("an Enter replay after Windows Chromium's Process key confirms without sending", () => {
  const timeStamp = performance.now();
  expect(outcome({ key: "Process", keyCode: 229, timeStamp })).toEqual([]);
  expect(outcome({ key: "Enter", keyCode: 13, timeStamp })).toEqual(["prevented"]);
});
