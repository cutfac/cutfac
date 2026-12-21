import { expect, test } from "bun:test";

import { Result } from "effect";

import type { Planning } from "../src/core/planning.ts";
import {
  applyCanvasOps,
  type CanvasItem,
  type CanvasOp,
  type PlanningCanvas,
} from "../src/core/planningCanvas.ts";
import {
  CANVAS_WRITE_TIMEOUT_MS,
  CanvasWriteTimedOut,
  canvasTransactions,
  type CanvasTimer,
} from "../web/src/components/editor/canvas-transactions.ts";

const note: CanvasItem = { id: "n", kind: "note", text: "", x: 0, y: 0 };

const move = (x: number): [CanvasOp] => [{ op: "move", id: "n", x, y: 0 }];

const staleMove: CanvasOp[] = [{ op: "move", id: "n", x: 5, y: 0, expected: { rev: 7 } }];

/** Timers that fire only when the test moves time on. */
function manualTimer() {
  let now = 0;
  const due = new Set<{ readonly at: number; readonly fire: () => void }>();

  const timer: CanvasTimer = (ms, fire) => {
    const entry = { at: now + ms, fire };
    due.add(entry);

    return () => {
      due.delete(entry);
    };
  };

  async function advance(ms: number) {
    await Bun.sleep(0);
    now += ms;

    for (const entry of due) {
      if (entry.at > now) continue;
      due.delete(entry);
      entry.fire();
    }

    await Bun.sleep(0);
  }

  return { timer, advance, live: () => due.size };
}

/** What a promise settled to within a real deadline, so a hang fails fast instead of stalling. */
const soon = <A>(promise: Promise<A>) =>
  Promise.race([promise, Bun.sleep(300).then(() => "still waiting" as const)]);

/** A client queue against a server that applies ops with the core rules and can stop answering. */
function setup() {
  let canvas: PlanningCanvas = { items: [note] };
  let revision = 0;
  let acknowledged = canvas;
  let silentSends = 0;
  let brokenSends = 0;
  const signals: AbortSignal[] = [];
  let silentReloads = 0;
  let notLoaded = 0;
  let caughtUp = 0;
  const stalledReloads: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  const refusals: Error[] = [];
  const unanswered: Array<{ readonly signal: AbortSignal; readonly land: () => void }> = [];
  const clock = manualTimer();

  const book = (): Planning => ({
    version: 1,
    created: "1",
    versions: [],
    drafts: [],
    canvas,
    revision,
  });

  function apply(ops: readonly CanvasOp[]) {
    const next = applyCanvasOps(canvas, ops, [], revision + 1);

    if (Result.isFailure(next)) throw new Error(next.failure.message);

    if (next.success !== canvas) revision += 1;
    canvas = next.success;

    return book();
  }

  async function serve(ops: readonly CanvasOp[], signal: AbortSignal) {
    if (silentSends === 0) return apply(ops);
    silentSends -= 1;
    const answer = Promise.withResolvers<Planning>();

    signal.addEventListener("abort", () => answer.reject(new Error("aborted")));

    unanswered.push({
      signal,
      land: () => {
        try {
          answer.resolve(apply(ops));
        } catch (error) {
          answer.reject(error);
        }
      },
    });

    return answer.promise;
  }

  const transactions = canvasTransactions(
    {
      send: (ops, signal, before) => {
        signals.push(signal);

        if (brokenSends === 0)
          return serve(ops, signal).then((saved) => {
            signal.throwIfAborted();
            acknowledged = saved.canvas ?? acknowledged;

            return { sent: ops, before, after: acknowledged };
          });
        brokenSends -= 1;
        throw new Error("The request couldn't start.");
      },
      acknowledged: () => acknowledged,
      refused: async (error) => {
        refusals.push(error);

        if (silentReloads === 0) {
          acknowledged = canvas;

          return;
        }

        silentReloads -= 1;
        const reload = Promise.withResolvers<void>();

        stalledReloads.push(reload);
        await reload.promise;
      },
      reloadFailed: () => {
        notLoaded += 1;

        return () => {
          caughtUp += 1;
        };
      },
    },
    clock.timer,
  );

  return {
    transactions,
    clock,
    refusals,
    unanswered,
    notLoaded: () => notLoaded,
    caughtUp: () => caughtUp,
    stalledReloads,
    server: () => canvas.items.find((item) => item.id === "n"),
    shown: () => acknowledged.items.find((item) => item.id === "n"),
    signals,
    silenceSend: () => {
      silentSends += 1;
    },
    breakSend: () => {
      brokenSends += 1;
    },
    silenceReload: () => {
      silentReloads += 1;
    },
  };
}

test("a canvas write the server never answers gives up after the timeout, and the next one lands", async () => {
  const board = setup();

  board.silenceSend();
  const first = board.transactions.commit({ ops: move(10) });

  await board.clock.advance(CANVAS_WRITE_TIMEOUT_MS);

  expect(await soon(first)).toBe(false);
  expect(board.refusals).toHaveLength(1);
  expect(board.refusals[0]).toBeInstanceOf(CanvasWriteTimedOut);
  expect(board.unanswered[0]?.signal.aborted).toBeTrue();
  expect(await soon(board.transactions.commit({ ops: move(20) }))).toBe(true);
  expect(board.server()).toMatchObject({ x: 20 });
  expect(board.refusals).toHaveLength(1);
});

test("a reload that never answers after a refusal doesn't hold up the next write", async () => {
  const board = setup();

  board.silenceReload();
  const stale = board.transactions.commit({ ops: staleMove });

  await board.clock.advance(CANVAS_WRITE_TIMEOUT_MS);

  expect(await soon(stale)).toBe(false);
  expect(board.notLoaded()).toBe(1);
  expect(await soon(board.transactions.commit({ ops: move(20) }))).toBe(true);
  expect(board.server()).toMatchObject({ x: 20 });
});

test("a stalled reload that succeeds later takes back its report, once", async () => {
  const board = setup();

  board.silenceReload();
  const stale = board.transactions.commit({ ops: staleMove });

  await board.clock.advance(CANVAS_WRITE_TIMEOUT_MS);

  expect(await soon(stale)).toBe(false);
  expect(board.caughtUp()).toBe(0);
  board.stalledReloads[0]?.resolve();
  await board.clock.advance(CANVAS_WRITE_TIMEOUT_MS);

  expect(board.notLoaded()).toBe(1);
  expect(board.caughtUp()).toBe(1);
});

test("a stalled reload that fails later leaves its report up", async () => {
  const board = setup();

  board.silenceReload();
  const stale = board.transactions.commit({ ops: staleMove });

  await board.clock.advance(CANVAS_WRITE_TIMEOUT_MS);

  expect(await soon(stale)).toBe(false);
  board.stalledReloads[0]?.reject(new Error("offline"));
  await board.clock.advance(CANVAS_WRITE_TIMEOUT_MS);

  expect(board.notLoaded()).toBe(1);
  expect(board.caughtUp()).toBe(0);
});

test("a send that throws before returning a promise is refused and lets go of its timer and request", async () => {
  const board = setup();

  board.breakSend();

  expect(await soon(board.transactions.commit({ ops: move(10) }))).toBe(false);
  expect(board.refusals.map((error) => error.message)).toEqual(["The request couldn't start."]);
  expect(board.clock.live()).toBe(0);
  expect(board.signals[0]?.aborted).toBeTrue();
  expect(await soon(board.transactions.commit({ ops: move(20) }))).toBe(true);
});

test("a refusal waits for the serial reload barrier, retracting a warning if it settles after the timeout", async () => {
  const board = setup();

  board.silenceReload();
  const replaced = board.transactions.commit({ ops: staleMove });

  await board.clock.advance(0);
  board.stalledReloads[0]?.resolve();

  expect(await soon(replaced)).toBe(false);
  expect(board.notLoaded()).toBe(0);
  board.silenceReload();
  const stalled = board.transactions.commit({ ops: staleMove });

  await board.clock.advance(CANVAS_WRITE_TIMEOUT_MS);

  expect(await soon(stalled)).toBe(false);
  board.stalledReloads[1]?.resolve();
  await board.clock.advance(0);

  expect(board.notLoaded()).toBe(1);
  expect(board.caughtUp()).toBe(1);
});

test("waiting for the canvas to settle ends false once a write times out", async () => {
  const board = setup();

  board.silenceSend();
  const write = board.transactions.commit({ ops: move(10) });
  const settled = board.transactions.settled();

  await board.clock.advance(CANVAS_WRITE_TIMEOUT_MS);

  expect(await soon(settled)).toBe(false);
  expect(await soon(write)).toBe(false);
});

test("a write that lands after the client gave up doesn't overwrite a newer change", async () => {
  const board = setup();

  board.silenceSend();
  const late = board.transactions.commit({ ops: move(10) });

  await board.clock.advance(CANVAS_WRITE_TIMEOUT_MS);

  expect(await soon(late)).toBe(false);
  expect(await soon(board.transactions.commit({ ops: move(20) }))).toBe(true);
  expect(board.unanswered[0]?.land).toBeFunction();
  expect(() => board.unanswered[0]?.land()).not.toThrow();
  await Bun.sleep(0);

  expect(board.server()).toMatchObject({ x: 20 });
  expect(board.shown()).toMatchObject({ x: 20 });
  expect(board.refusals).toHaveLength(1);
});

test("a write that lands after the client gave up makes the next stale write conflict and reload", async () => {
  const board = setup();

  board.silenceSend();
  const late = board.transactions.commit({ ops: move(10) });

  await board.clock.advance(CANVAS_WRITE_TIMEOUT_MS);

  expect(await soon(late)).toBe(false);
  board.unanswered[0]?.land();

  expect(await soon(board.transactions.commit({ ops: move(20) }))).toBe(false);
  expect(board.server()).toMatchObject({ x: 10 });
  expect(board.shown()).toMatchObject({ x: 10 });
  expect(board.refusals).toHaveLength(2);
  expect(board.refusals[0]).toBeInstanceOf(CanvasWriteTimedOut);
  expect(board.refusals[1]?.message).toBe("That item changed on the board.");
});
