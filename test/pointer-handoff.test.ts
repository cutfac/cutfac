import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";

import { Option } from "effect";
import { act, createElement } from "react";

import { EditorSession } from "../web/src/lib/editor-session.ts";
import { clearHandedPointers, handPointer } from "../web/src/lib/pointer-handoff.ts";
import { episode, snapshot } from "./editorTabsSupport.ts";
import {
  applyPointerRequestEnv,
  composerFor,
  item,
  outro,
  recap,
  restorePointerRequestEnv,
  settle,
  show,
  teaser,
} from "./pointerRequestSupport.ts";

beforeAll(applyPointerRequestEnv);

afterEach(() => {
  clearHandedPointers();
});

afterAll(restorePointerRequestEnv);

const part = { ...teaser(), part: { key: "clip", revision: "saved", timecode: 3, end: 5 } };

test("a fresh session delivers once if the destination unmounts and returns before hydration", async () => {
  const session = new EditorSession();
  const compose = composerFor(session);
  const { PinPlanningChat } = await import("../web/src/components/editor/composer.tsx");
  const pin = mock((_value: boolean) => {});
  const destination = () => createElement(PinPlanningChat, { value: pin }, compose(false));
  await using view = await show(destination());
  handPointer(item.id, part);
  await view.update(null);
  await view.update(destination());
  expect(pin).not.toHaveBeenCalled();
  await act(() => session.rememberItem(item));
  expect(view.box().pointerInput?.pointers).toEqual([part]);
  await view.update(null);
  await view.update(destination());
  expect(pin.mock.calls).toEqual([[true]]);
});

test("clearing the view suspends delivery until the same item is remembered again", async () => {
  const session = new EditorSession();
  session.rememberItem(item);
  await using view = await show(composerFor(session)(false));
  await act(() => session.clearView());
  await act(() => handPointer(item.id, part));
  expect(session.get("pointers")).toEqual([]);
  await act(() => session.rememberItem(item));
  expect(view.box().pointerInput?.pointers).toEqual([part]);
});

test("replacing a video frees its abandoned draft frame, but clearing the view doesn't", async () => {
  const { frameUrl, holdFrame } = await import("../web/src/lib/pointer-frames.ts");
  const session = new EditorSession();
  session.rememberItem(item);
  session.set("pointers", [{ pointer: part, token: "attachment" }]);
  holdFrame(part.part.key, Promise.resolve(Option.some(new Blob(["preview"]))));
  await settle();
  session.clearView();
  expect(Option.isSome(frameUrl(part.part.key))).toBe(true);
  session.rememberItem(episode(item.id, "replacement"));
  await settle();
  expect(Option.isNone(frameUrl(part.part.key))).toBe(true);
});

test("a hand-off appends to the restored draft once, opens chat and keeps taking live drops", async () => {
  const saved = snapshot(item.id, {
    created: item.doc.created,
    tab: "details",
    pointers: [{ pointer: teaser(), token: "original" }],
  });

  const session = new EditorSession(undefined, saved);
  const compose = composerFor(session);
  handPointer(item.id, part);
  handPointer(item.id, recap);
  handPointer(item.id, part);
  await using view = await show(compose(false));
  expect(view.box().pointerInput?.pointers).toEqual([]);
  await act(() => session.rememberItem(item));
  expect(view.box().pointerInput?.pointers).toEqual([teaser(), part, recap]);
  expect(session.get("tab")).toBe("chat");
  await act(() => handPointer(item.id, outro));
  expect(view.box().pointerInput?.pointers).toEqual([teaser(), part, recap, outro]);
  await view.update(null);
  session.set("pointers", []);
  await view.update(compose(false));
  expect(view.box().pointerInput?.pointers).toEqual([]);
});

test("neither a stale tab nor another video at the same id can take the pending selection", async () => {
  const session = new EditorSession();
  session.rememberItem(episode("other"));
  handPointer(item.id, part);
  await using view = await show(composerFor(session)(false));
  expect(view.box().pointerInput?.pointers).toEqual([]);
  await act(() => session.rememberItem(episode(item.id, "old")));
  expect(view.box().pointerInput?.pointers).toEqual([]);
  await act(() => session.rememberItem(item));
  expect(view.box().pointerInput?.pointers).toEqual([part]);
});
