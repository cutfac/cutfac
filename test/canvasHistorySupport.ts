import { Option, Result } from "effect";

import { syncRowBindings } from "../src/core/canvasFigureEdit.ts";
import { canvasLookup } from "../src/core/canvasLayout.ts";
import type { CutFigure } from "../src/core/cutFigure.ts";
import type { Planning } from "../src/core/planning.ts";
import {
  applyCanvasOps,
  type CanvasItem,
  type CanvasOp,
  type PlanningCanvas,
} from "../src/core/planningCanvas.ts";
import type { Concept } from "../src/core/storyboard.ts";
import { optimisticCanvas } from "../web/src/components/editor/canvas-guards.ts";
import {
  historyStore,
  recordCut,
  type HistoryStore,
} from "../web/src/components/editor/canvas-history.ts";
import { canvasTransactions } from "../web/src/components/editor/canvas-transactions.ts";
import { canvasUndo, type CutRestore } from "../web/src/components/editor/canvas-undo.ts";
import { shotFigures } from "../web/src/components/editor/shot-figures.ts";
import { shotOf } from "./adoptionFixtures.ts";

export const note = (id: string, x = 0, text = ""): CanvasItem => ({
  id,
  kind: "note",
  text,
  x,
  y: 0,
});

export const rect = (id: string, x = 0.1): CutFigure => ({
  id,
  kind: "rect",
  x,
  y: 0.1,
  w: 0.3,
  h: 0.3,
});

const noCuts: CutRestore = {
  pageKey: () => "page",
  figures: () => Option.none(),
  apply: () => false,
};

const bookOf = (canvas: PlanningCanvas, revision: number): Planning => ({
  version: 1,
  created: "1",
  versions: [],
  drafts: [],
  canvas,
  revision,
});

/**
 * A board whose server applies ops with the core canvas rules, freezes arrows bound to what a write
 * took away, and stamps a new rev per request.
 */
export function board(
  items: readonly CanvasItem[],
  options: { store?: HistoryStore; cuts?: CutRestore } = {},
) {
  const store = options.store ?? historyStore();
  let revision = Math.max(0, ...items.map((item) => item.rev ?? 0));
  let server: PlanningCanvas = { items };
  let acknowledged = server;
  let now = 0;
  let skipped = 0;
  const requests: CanvasOp[][] = [];
  const refusals: string[] = [];

  const holds: Array<{
    readonly promise: Promise<void>;
    readonly resolve: () => void;
    readonly applied: boolean;
  }> = [];

  function apply(ops: readonly CanvasOp[]) {
    const next = applyCanvasOps(server, ops, [], revision + 1);

    if (Result.isFailure(next)) throw new Error(next.failure.message);
    const synced = syncRowBindings(bookOf(server, revision), bookOf(next.success, revision + 1));

    const canvas = synced.canvas ?? next.success;

    if (canvas !== server) revision += 1;
    server = canvas;
  }

  const transactions = canvasTransactions({
    send: async (ops) => {
      requests.push([...ops]);
      const held = holds.shift();

      if (held?.applied) apply(ops);
      await held?.promise;

      if (!held?.applied) apply(ops);

      return bookOf(server, revision);
    },
    acknowledged: () => acknowledged,
    saved: (book) => {
      acknowledged = book.canvas ?? acknowledged;
    },
    refused: async (error) => {
      refusals.push(error.message);
      acknowledged = server;
    },
    reloadFailed: () => () => {},
  });

  /** The board as the user sees it: acknowledged, with queued writes drawn on top. */
  const view = () => optimisticCanvas(acknowledged, transactions.pending(), []);

  const history = canvasUndo({
    store,
    commit: transactions.commit,
    canvas: () => acknowledged,
    shown: view,
    lookup: (live) => canvasLookup(live),
    cuts: options.cuts ?? noCuts,
    skipped: () => {
      skipped += 1;
    },
    now: () => now,
  });

  history.own();

  return {
    history,
    store,
    transactions,
    requests,
    item: (id: string) => server.items.find((entry) => entry.id === id),
    ids: () => server.items.map((entry) => entry.id).join(""),
    shown: (id: string) => view().items.find((e) => e.id === id),
    view,
    skipped: () => skipped,
    refusals: () => refusals,
    later: (ms: number) => {
      now += ms;
    },
    /** Holds the server's answer to the next request until the returned function runs. */
    hold: () => {
      const held = Promise.withResolvers<void>();
      holds.push({ ...held, applied: false });

      return () => held.resolve();
    },
    /** Applies the next request at once but holds the server's answer until the returned function runs. */
    holdReply: () => {
      const held = Promise.withResolvers<void>();
      holds.push({ ...held, applied: true });

      return () => held.resolve();
    },
    /** A live reload that shows the server's canvas before this window's own answers arrive. */
    refresh: () => {
      acknowledged = server;
    },
    /** Another writer's change; `seen` once this window has reloaded it. */
    agent: (ops: readonly CanvasOp[], seen = true) => {
      apply(ops);

      if (seen) acknowledged = server;
    },
  };
}

export function cutBoard(items: readonly CanvasItem[] = []) {
  const store = historyStore();
  let plan: Concept = { title: "Door", why: "Open", shots: [shotOf("s1", 1), shotOf("s2", 1)] };
  let locked = false;

  const cuts = shotFigures({
    pageKey: () => "page",
    editable: () => !locked,
    plan: () => Option.some(plan),
    save: (next) => {
      plan = next;
    },
    record: (entry) => recordCut(store, entry),
  });

  return {
    cuts,
    canvas: board(items, { store, cuts }),
    plan: () => plan,
    edit: (next: Concept) => {
      plan = next;
    },
    lock: (next: boolean) => {
      locked = next;
    },
  };
}
