import { afterAll, afterEach, beforeAll, expect, jest, spyOn, test } from "bun:test";

import { Option } from "effect";
import { act, createElement } from "react";

import type { EditReceipt, ItemPointer } from "../web/src/api.ts";
import { en } from "../web/src/i18n/en.tsx";
import { EditorContext } from "../web/src/lib/editor-context.ts";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import {
  api,
  applyPointerRequestEnv,
  ask,
  captured,
  composerFor,
  editInput,
  frameUploads,
  frameUrl,
  holdFrame,
  i18n,
  item,
  MAX_FRAMES,
  noop,
  PendingPointers,
  pinFrames,
  receipt,
  recap,
  releaseFrame,
  resetPointerRequests,
  restorePointerRequestEnv,
  sendRequest,
  settle,
  show,
  staged,
  teaser,
  teaserPart,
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

test("the line of videos the next request takes names each part where it is in its video", async () => {
  using words = spyOn(i18n, "useMessages");
  const session = new EditorSession();
  const box = teaserPart("box", { region: { x: 0.1, y: 0.1, w: 0.5, h: 0.5, at: 4 } });

  words.mockReturnValue(en);
  session.set(
    "pointers",
    [teaser(), teaserPart("range"), box].map((pointer, index) => ({ token: `t${index}`, pointer })),
  );

  await using view = await show(
    createElement(EditorContext, { value: session }, createElement(PendingPointers)),
  );

  expect(view.titles()).toEqual(["teaser", "teaser · 0:03.0–0:05.0", "teaser · box at 0:04.0"]);
});

const framed = (key: string): ItemPointer => {
  const { part, ...rest } = teaserPart(key);

  return { ...rest, part: { ...part!, frame: staged } };
};

test("a part goes with its frame when the upload lands within four seconds, and without it otherwise", async () => {
  using post = spyOn(api, "requestEdit").mockResolvedValue(receipt);
  using upload = spyOn(frameUploads, "uploadPointerFrame");
  const late = Promise.withResolvers<string>();

  upload
    .mockResolvedValueOnce(staged)
    .mockRejectedValueOnce(new Error("Offline"))
    .mockImplementationOnce(() => late.promise)
    .mockImplementationOnce(() => new Promise(() => {}));

  for (const key of ["shown", "failed", "late", "stuck"]) holdFrame(key, captured());
  await settle();
  expect(Option.isSome(frameUrl("shown"))).toBe(true);

  const restored = teaserPart("restored", { timecode: 4 });
  await sendRequest(item, ask([teaserPart("shown"), teaserPart("failed"), restored]), noop, noop);
  jest.useFakeTimers();

  try {
    const inTime = sendRequest(item, ask([teaserPart("late")]), noop, noop);
    jest.advanceTimersByTime(3_999);
    late.resolve(staged);
    await inTime;

    const tooLate = sendRequest(item, ask([teaserPart("stuck")]), noop, noop);
    jest.advanceTimersByTime(4_000);
    await tooLate;
  } finally {
    jest.useRealTimers();
  }

  expect(post.mock.calls.map(([, input]) => input.pointers)).toEqual([
    [framed("shown"), teaserPart("failed"), restored],
    [framed("late")],
    [teaserPart("stuck")],
  ]);
  expect(upload).toHaveBeenCalledTimes(4);
  expect(Option.isNone(frameUrl("shown"))).toBe(true);
});

/** Preparing a selection's footage cuts it to a new revision. */
const cutFootage = async () => ({ media: "a-cut.mp4", revision: "r2" });

test("a send that failed after its footage was prepared goes again under the same request key", async () => {
  using post = spyOn(api, "requestEdit")
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce(receipt);

  using upload = spyOn(frameUploads, "uploadPointerFrame").mockResolvedValue(staged);
  const first = { ...ask([teaserPart("retried")]), media: "a.mp4", revision: "r1", timecode: 1 };
  holdFrame("retried", captured());
  await expect(sendRequest(item, first, noop, noop, cutFootage)).rejects.toThrow("Offline");
  await sendRequest(item, { ...first, media: "a-cut.mp4", revision: "r2" }, noop, noop);

  const [failed, retried] = post.mock.calls.map(([, input]) => input);
  expect(failed?.pointers).toEqual([framed("retried")]);
  expect(retried).toEqual(failed);
  expect(upload).toHaveBeenCalledTimes(1);
});

test("a part taken off while its request is being prepared still goes with its frame, then lets go", async () => {
  using post = spyOn(api, "requestEdit").mockResolvedValue(receipt);
  using upload = spyOn(frameUploads, "uploadPointerFrame").mockResolvedValue(staged);
  const preparing = Promise.withResolvers<{ media: string; revision: string }>();
  const input = { ...ask([teaserPart("removed")]), timecode: 1 };

  holdFrame("removed", captured());
  await settle();

  const sending = sendRequest(item, input, noop, noop, () => preparing.promise);
  releaseFrame("removed");
  preparing.resolve({ media: "a.mp4", revision: "r1" });
  await sending;

  expect([post.mock.calls[0]?.[1].pointers, upload.mock.calls.length]).toEqual([
    [framed("removed")],
    1,
  ]);
  expect(Option.isNone(frameUrl("removed"))).toBe(true);
});

test("at most 24 frames are held: the least recently used goes first, never one a send is taking", async () => {
  using revoke = spyOn(URL, "revokeObjectURL");
  const keys = Array.from({ length: 23 }, (_, index) => `frame-${index}`);

  holdFrame("taken", captured());
  const unpin = pinFrames([teaserPart("taken")]);

  for (const key of keys) holdFrame(key, captured());
  await settle();

  const oldest = frameUrl("frame-0");
  holdFrame("newest", captured());
  await settle();
  unpin();

  expect(MAX_FRAMES).toBe(24);
  expect(revoke).toHaveBeenLastCalledWith(Option.getOrThrow(oldest));
  expect(
    ["taken", "frame-0", "frame-1", "newest"].map((key) => Option.isSome(frameUrl(key))),
  ).toEqual([true, false, true, true]);
});

/** A run listener that fails. */
const throwing = () => {
  throw new Error("Listener");
};

test("a send whose run listener throws still lets go of the frames it took", async () => {
  using post = spyOn(api, "requestEdit").mockResolvedValue(receipt);
  holdFrame("thrown", captured());
  await settle();
  await expect(sendRequest(item, ask([teaserPart("thrown")]), noop, throwing)).rejects.toThrow(
    "Listener",
  );

  expect(Option.isSome(frameUrl("thrown"))).toBe(true);
  releaseFrame("thrown");
  expect([post.mock.calls.length, Option.isNone(frameUrl("thrown"))]).toEqual([0, true]);
});

test("frames past 24 held while sends took them go once the sends settle, least recently used first", async () => {
  using revoke = spyOn(URL, "revokeObjectURL");
  const keys = Array.from({ length: MAX_FRAMES + 1 }, (_, index) => `pinned-${index}`);

  const unpins = keys.map((key) => {
    holdFrame(key, captured());

    return pinFrames([teaserPart(key)]);
  });

  await settle();

  const oldest = frameUrl("pinned-0");

  for (const unpin of unpins) unpin();

  expect(revoke).toHaveBeenLastCalledWith(Option.getOrThrow(oldest));
  expect(keys.filter((key) => Option.isSome(frameUrl(key)))).toEqual(keys.slice(1));
});
