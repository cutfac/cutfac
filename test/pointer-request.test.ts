import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";

import { act } from "react";

import type { EditReceipt } from "../web/src/api.ts";
import { en } from "../web/src/i18n/en.tsx";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import {
  api,
  applyPointerRequestEnv,
  ask,
  composerFor,
  editInput,
  i18n,
  item,
  noop,
  receipt,
  recap,
  resetPointerRequests,
  restorePointerRequestEnv,
  sendRequest,
  settle,
  show,
  teaser,
} from "./pointerRequestSupport.ts";

beforeAll(applyPointerRequestEnv);

afterEach(resetPointerRequests);

afterAll(restorePointerRequestEnv);

test("request keys follow which videos a request points at; an identical failed send keeps its key", async () => {
  using post = spyOn(api, "requestEdit").mockRejectedValue(new Error("Offline"));

  const sent = [
    [teaser("2026-11-01")],
    [teaser("2026-11-01")],
    [teaser("2026-12-01")],
    [teaser()],
    [recap, teaser("2026-11-01")],
    [teaser("2026-11-01"), recap],
  ];

  for (const pointers of sent)
    await expect(sendRequest(item, ask(pointers), noop, noop)).rejects.toThrow("Offline");

  const keys = post.mock.calls.map(([, input]) => input.requestKey);

  expect(keys[0]).toBeString();
  expect(keys[1]).toBe(keys[0]);
  expect(new Set(keys).size).toBe(5);
});

test("a request pointing at another video waits for the run instead of steering it", () => {
  const range = { start: 1, end: 2 };

  const steered = editInput("Brighter", "claude", {}, undefined, range, 1, [], "steer", "rev-1");

  const pointed = editInput(
    "Like the teaser",
    "claude",
    {},
    undefined,
    range,
    1,
    [],
    "steer",
    "rev-1",
    [teaser("2026-11-01")],
  );

  expect([steered.delivery, steered.pointers]).toEqual(["steer", undefined]);
  expect(pointed).toMatchObject({
    delivery: "queue",
    pointers: [teaser("2026-11-01")],
    timecode: 1,
    end: 2,
    revision: "rev-1",
  });
});

test("a failed chat send keeps the attached videos; a later success clears only the ones it took", async () => {
  using words = spyOn(i18n, "useMessages");
  using post = spyOn(api, "requestEdit").mockRejectedValueOnce(new Error("Offline"));
  const session = new EditorSession();
  const first = { token: "first", pointer: teaser("2026-11-01") };
  const later = { token: "later", pointer: recap };

  words.mockReturnValue(en);
  session.rememberItem(item);
  session.set("message", "Use this pacing");
  session.set("pointers", [first]);

  await using view = await show(composerFor(session)(false));

  await act(() => view.box().onSend("steer"));
  await settle();
  expect(session.get("pointers")).toEqual([first]);

  const pending = Promise.withResolvers<EditReceipt>();
  post.mockImplementationOnce(() => pending.promise);
  await act(() => view.box().onSend("steer"));
  await act(() => session.set("pointers", (current) => [...current, later]));
  await act(async () => pending.resolve(receipt));
  await settle();

  expect(post.mock.calls.map(([, input]) => [input.pointers, input.delivery])).toEqual([
    [[first.pointer], "queue"],
    [[first.pointer], "queue"],
  ]);
  expect(session.get("pointers")).toEqual([later]);
});

test("an answer to the agent's question goes without the attached videos, which wait for the next request", async () => {
  using words = spyOn(i18n, "useMessages");
  using post = spyOn(api, "requestEdit").mockResolvedValue(receipt);
  const session = new EditorSession();
  const attached = { token: "first", pointer: teaser("2026-11-01") };
  const composer = composerFor(session);

  words.mockReturnValue(en);
  session.rememberItem(item);
  session.set("message", "Yes, keep the intro");
  session.set("pointers", [attached]);
  await using view = await show(composer(true));

  expect(view.box().pointerInput).toBeUndefined();
  await act(() => view.box().onSend("steer"));
  await settle();

  expect(post.mock.calls.map(([, input]) => [input.pointers, input.delivery])).toEqual([
    [undefined, "steer"],
  ]);
  expect(session.get("pointers")).toEqual([attached]);

  await view.update(composer(false));
  expect(view.box().pointerInput?.pointers).toEqual([attached.pointer]);
});
