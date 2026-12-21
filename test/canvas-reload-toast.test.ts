import { afterAll, afterEach, beforeAll, expect, jest, mock, spyOn, test } from "bun:test";

import type { MouseEvent } from "react";
import type { Action, ExternalToast } from "sonner";

import type { Planning } from "../src/core/planning.ts";
import type { ItemDetail } from "../web/src/api.ts";
import { CANVAS_WRITE_TIMEOUT_MS } from "../web/src/components/editor/canvas-transactions.ts";
import { en } from "../web/src/i18n/en.tsx";
import { addNote, mountBoard, settle, stubBrowser } from "./canvasReloadSupport.ts";

const browser = { restore: () => {} };

beforeAll(async () => {
  browser.restore = await stubBrowser();
});

afterEach(() => {
  jest.useRealTimers();
  mock.restore();
});

afterAll(() => browser.restore());

const conflict = "That item changed on the board.";

/** A canvas write the server never answers; it ends only when the client aborts it. */
const unanswered = (signal: AbortSignal | undefined) =>
  new Promise<Planning>((_, reject) => {
    signal?.addEventListener("abort", () => reject(new Error("aborted")));
  });

const never = () => new Promise<ItemDetail>(() => {});

/**
 * The planning board of a new item, whose canvas writes and reloads take the next answer the test
 * queued for them. With none queued, a write is refused and a reload never answers.
 */
async function setup(id: string) {
  const { toast } = await import("sonner");
  const { api } = await import("../web/src/api.ts");
  const { itemStore } = await import("../web/src/lib/item-store.ts");
  const errors = spyOn(toast, "error").mockImplementation(() => "");
  const dismissed = spyOn(toast, "dismiss").mockImplementation(() => "");
  const writes: Array<(signal: AbortSignal | undefined) => Promise<Planning>> = [];
  const reloads: Array<() => Promise<ItemDetail>> = [];
  const reloadSignals: Array<AbortSignal | undefined> = [];

  spyOn(api, "changePlanning").mockImplementation(async (_id, _change, signal) => ({
    planning: await (writes.shift() ?? (() => Promise.reject(new Error(conflict))))(signal),
    revision: "saved",
  }));

  spyOn(api, "item").mockImplementation((_id, signal) => {
    reloadSignals.push(signal);

    const aborted = new Promise<never>((_, reject) =>
      signal?.addEventListener("abort", () => reject(new Error("aborted"))),
    );

    return Promise.race([(reloads.shift() ?? never)(), aborted]);
  });

  const { item, planning } = await mountBoard(id);

  const syncToasts = () =>
    errors.mock.calls.filter(([, options]) => String(options?.id).startsWith("canvas-sync"));

  const dismissals = (toastId: string | number | undefined) =>
    dismissed.mock.calls.filter(([dismissedId]) => dismissedId === toastId).length;

  return {
    item,
    planning,
    store: itemStore(id),
    writes,
    reloads,
    reloadSignals,
    errors,
    syncToasts,
    dismissals,
  };
}

const isAction = (action: ExternalToast["action"]): action is Action =>
  action instanceof Object && "onClick" in action;

/** What a promise settled to within a real deadline, so a hang fails fast instead of stalling. */
const soon = <A>(promise: Promise<A>) =>
  Promise.race([promise, Bun.sleep(300).then(() => "still waiting" as const)]);

/** Presses a toast's button the way sonner does; true if the handler kept the toast open. */
async function press(options: ExternalToast | undefined) {
  const action = options?.action;

  if (!isAction(action)) throw new Error("The toast has no button.");
  const preventDefault = mock(() => {});
  // SAFETY: The handler reads nothing from the event but calls `preventDefault`, as sonner expects.
  const event = { preventDefault } as Partial<MouseEvent<HTMLButtonElement>>;

  // SAFETY: See above; the rest of the event is never read.
  await settle(() => action.onClick(event as MouseEvent<HTMLButtonElement>));

  return preventDefault.mock.calls.length > 0;
}

test("a refused write whose reload fails at once shows the couldn't-load toast once", async () => {
  const board = await setup("reload-fails-at-once");

  board.reloads.push(() => Promise.reject(new Error("offline")));
  const { landed } = await addNote(board.planning);

  expect(await landed).toBe(false);
  expect(board.errors.mock.calls.map(([message]) => message)).toEqual([
    conflict,
    en.canvasChange.notLoaded,
  ]);
  expect(board.syncToasts()).toMatchObject([
    [en.canvasChange.notLoaded, { duration: Number.POSITIVE_INFINITY, closeButton: true }],
  ]);
});

test("a timed-out canvas response cannot hold the planning lane or land over the next save", async () => {
  const board = await setup("stuck-lane");
  const first = Promise.withResolvers<Planning>();
  const initial = board.item.planning;
  const saved = { ...initial, revision: 2 };
  board.writes.push(
    () => first.promise,
    async () => saved,
  );
  board.reloads.push(async () => board.item);
  const { landed } = await addNote(board.planning, CANVAS_WRITE_TIMEOUT_MS);
  expect(await landed).toBeFalse();
  const next = await addNote(board.planning, CANVAS_WRITE_TIMEOUT_MS, CANVAS_WRITE_TIMEOUT_MS);
  await settle(() => first.resolve(initial));
  expect(await next.landed).toBeTrue();
  expect(board.store.data?.planning).toEqual(saved);
});

test("a reload that fails after it stalled leaves the couldn't-load toast up", async () => {
  const board = await setup("reload-fails");
  const reload = Promise.withResolvers<ItemDetail>();

  board.reloads.push(() => reload.promise);
  const { landed } = await addNote(board.planning, CANVAS_WRITE_TIMEOUT_MS);

  expect(await landed).toBe(false);
  const [shown] = board.syncToasts();

  expect(shown).toMatchObject([
    en.canvasChange.notLoaded,
    { duration: Number.POSITIVE_INFINITY, closeButton: true },
  ]);
  await settle(() => reload.reject(new Error("offline")));

  expect(board.dismissals(shown?.[1]?.id)).toBe(0);
});

test("a successful reload after a stalled read closes the couldn't-load toast, once", async () => {
  const board = await setup("reload-succeeds");
  const reload = Promise.withResolvers<ItemDetail>();

  const { landed } = await addNote(board.planning, CANVAS_WRITE_TIMEOUT_MS);

  expect(await landed).toBe(false);
  const [shown] = board.syncToasts();

  board.reloads.push(() => reload.promise);
  await press(shown?.[1]);
  await settle(() => reload.resolve(board.item));

  expect(board.dismissals(shown?.[1]?.id)).toBe(1);
});

test("an item's reload that succeeds in time closes its couldn't-load toast and no other item's", async () => {
  const board = await setup("caught-up");
  const other = await mountBoard("caught-up-other");

  await addNote(board.planning, CANVAS_WRITE_TIMEOUT_MS);
  await addNote(other.planning, CANVAS_WRITE_TIMEOUT_MS);
  const [mine, theirs] = board.syncToasts();

  expect([mine?.[0], theirs?.[0]]).toEqual([en.canvasChange.notLoaded, en.canvasChange.notLoaded]);
  board.reloads.push(() => Promise.resolve(board.item));
  const mineRefused = await addNote(board.planning);

  expect(await mineRefused.landed).toBe(false);
  expect(board.dismissals(mine?.[1]?.id)).toBe(1);
  expect(board.dismissals(theirs?.[1]?.id)).toBe(0);
  board.reloads.push(() => Promise.resolve(other.item));
  const theirsRefused = await addNote(other.planning);

  expect(await theirsRefused.landed).toBe(false);
  expect(board.dismissals(theirs?.[1]?.id)).toBe(1);
});

test("a newer sync toast gets its own id and closes the one before, whose Reload then does nothing", async () => {
  const board = await setup("newer-toast");

  await addNote(board.planning, CANVAS_WRITE_TIMEOUT_MS);
  board.writes.push(unanswered);
  board.reloads.push(() => Promise.resolve(board.item));
  await addNote(board.planning, CANVAS_WRITE_TIMEOUT_MS);
  const [older, newer] = board.syncToasts();

  expect(older?.[0]).toBe(en.canvasChange.notLoaded);
  expect(newer).toEqual([en.canvasChange.writeTimedOut, { id: expect.any(String) }]);
  expect(newer?.[1]?.id).not.toBe(older?.[1]?.id);
  expect(board.dismissals(older?.[1]?.id)).toBe(1);
  const reloads = board.reloadSignals.length;

  await press(older?.[1]);

  expect(board.reloadSignals).toHaveLength(reloads);
});

test("a Reload that fails after a newer toast replaced its own leaves the newer one alone", async () => {
  const board = await setup("older-retry");
  const retry = Promise.withResolvers<ItemDetail>();

  await addNote(board.planning, CANVAS_WRITE_TIMEOUT_MS);
  const [stalled] = board.syncToasts();

  board.reloads.push(() => retry.promise);
  await press(stalled?.[1]);
  board.writes.push(unanswered);
  board.reloads.push(() => Promise.resolve(board.item));
  await addNote(board.planning, CANVAS_WRITE_TIMEOUT_MS);
  const shown = board.errors.mock.calls.length;
  const newer = board.syncToasts().at(-1);

  await settle(() => retry.reject(new Error("offline")));

  expect(board.errors.mock.calls).toHaveLength(shown);
  expect(board.dismissals(newer?.[1]?.id)).toBe(0);
});

test("Reload keeps the couldn't-load toast open until a reload succeeds; a new press queues a fresh read", async () => {
  const board = await setup("press-reload");

  await addNote(board.planning, CANVAS_WRITE_TIMEOUT_MS);
  const [shown] = board.syncToasts();
  const id = shown?.[1]?.id;

  board.reloads.push(() => Promise.reject(new Error("offline")));

  expect(await press(shown?.[1])).toBe(true);
  expect(board.dismissals(id)).toBe(0);
  const first = Promise.withResolvers<ItemDetail>();
  board.reloads.push(() => first.promise);
  await press(shown?.[1]);
  const slow = board.reloadSignals.at(-1);

  board.reloads.push(() => Promise.resolve(board.item));
  await press(shown?.[1]);

  expect(slow?.aborted).toBe(false);
  expect(board.reloadSignals.at(-1)).toBe(slow);
  expect(board.dismissals(id)).toBe(0);
  await settle(() => first.reject(new Error("offline")));
  expect(board.reloadSignals.at(-1)).not.toBe(slow);
  expect(board.dismissals(id)).toBe(1);
  expect(board.syncToasts()).toHaveLength(1);
});

test("a reload that a newer one replaced doesn't close the toast when it answers late", async () => {
  const board = await setup("superseded");
  const first = Promise.withResolvers<ItemDetail>();
  const second = Promise.withResolvers<ItemDetail>();

  board.reloads.push(() => first.promise);
  await addNote(board.planning, CANVAS_WRITE_TIMEOUT_MS);
  const [shown] = board.syncToasts();
  const id = shown?.[1]?.id;

  board.reloads.push(() => second.promise);
  await press(shown?.[1]);

  expect(board.reloadSignals[0]?.aborted).toBe(true);
  await settle(() => first.resolve(board.item));

  expect(board.dismissals(id)).toBe(0);
  await settle(() => second.resolve(board.item));

  expect(board.dismissals(id)).toBe(1);
});

test("a reload that a newer one replaced publishes nothing when its answer arrives after all", async () => {
  const board = await setup("superseded-publish");
  const first = Promise.withResolvers<ItemDetail>();

  board.reloads.push(() => first.promise);
  await addNote(board.planning, CANVAS_WRITE_TIMEOUT_MS);
  const [shown] = board.syncToasts();

  const fresh = { ...board.item, updatedAt: 99 };
  board.reloads.push(() => Promise.resolve(fresh));
  await press(shown?.[1]);
  expect(board.store.data?.updatedAt).toBe(99);

  await settle(() => first.resolve(board.item));

  expect(board.store.data?.updatedAt).toBe(99);
});

/**
 * A refused write whose reload fails at once, then a second one whose automatic reload `automatic`
 * answers, followed by Reload on the first one's warning, which succeeds.
 */
async function replacedByReload(id: string, automatic: () => Promise<ItemDetail>) {
  const board = await setup(id);

  board.reloads.push(() => Promise.reject(new Error("offline")));
  await addNote(board.planning);
  const [shown] = board.syncToasts();

  board.reloads.push(automatic);
  jest.useFakeTimers();
  let landed = Promise.resolve(true);
  await settle(() => {
    landed = board.planning.sendOps([
      { op: "add", item: { id: "n", kind: "note", text: "", x: 0, y: 0 } },
    ]);
  });
  jest.advanceTimersByTime(1);

  board.reloads.push(() => Promise.resolve(board.item));
  await press(shown?.[1]);

  return { board, landed, shown };
}

test("an automatic reload that fails with Reload queued shows no extra warning", async () => {
  const automatic = Promise.withResolvers<ItemDetail>();

  const { board, landed, shown } = await replacedByReload(
    "superseded-fails",
    () => automatic.promise,
  );

  expect(board.dismissals(shown?.[1]?.id)).toBe(0);
  await settle(() => automatic.reject(new Error("aborted")));
  jest.useRealTimers();

  expect(await soon(landed)).toBe(false);
  expect(board.dismissals(shown?.[1]?.id)).toBe(1);
  expect(board.syncToasts()).toHaveLength(1);
});

test("an automatic reload that never answers releases its write and the queued Reload at the deadline", async () => {
  const { board, landed, shown } = await replacedByReload("superseded-silent", never);
  await settle(() => jest.advanceTimersByTime(CANVAS_WRITE_TIMEOUT_MS - 1));
  jest.useRealTimers();

  expect(await soon(landed)).toBe(false);
  expect(board.dismissals(shown?.[1]?.id)).toBe(1);
  expect(board.syncToasts()).toHaveLength(1);
});
