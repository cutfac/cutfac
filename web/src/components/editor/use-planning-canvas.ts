import { Option } from "effect";
import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { canvasLookup } from "../../../../src/core/canvasLayout.ts";
import type { DraftValue, Planning } from "../../../../src/core/planning.ts";
import {
  canvasOf,
  type CanvasOp,
  type PlanningCanvas,
} from "../../../../src/core/planningCanvas.ts";
import type { ItemDetail } from "../../api.ts";
import { messages } from "../../i18n/index.ts";
import type { EditorSession } from "../../lib/editor-session.ts";
import { sendFailed } from "../../lib/notify.ts";
import type { Concept } from "../../lib/storyboard.ts";
import { optimisticCanvas } from "./canvas-guards.ts";
import { canvasHistory } from "./canvas-history.ts";
import { useCanvasOps } from "./canvas-ops.ts";
import type { CanvasTransactions } from "./canvas-transactions.ts";
import { canvasUndo } from "./canvas-undo.ts";
import type { CreativePage } from "./creative-page.ts";
import type { CanvasHistory, ShotFiguresUpdate } from "./figures/figure-contract.ts";
import { shotFigures } from "./shot-figures.ts";

export interface PlanningCanvasDeps {
  readonly item: ItemDetail;
  readonly page: CreativePage;
  readonly session: EditorSession;
  readonly disabled: boolean;
  /** The latest planning book the server acknowledged. */
  readonly book: () => Planning;
  readonly plan: () => Option.Option<Concept>;
  readonly change: (value: DraftValue) => void;
}

interface Bound {
  readonly deps: PlanningCanvasDeps;
  readonly cutLock: boolean;
  readonly transactions: CanvasTransactions;
}

const planEditable = ({ page, disabled }: PlanningCanvasDeps) =>
  page.kind === "board" && page.version !== undefined && !disabled && !page.queued;

/** Canvas writes, their undo history, and edits of figures inside the active row's cuts. */
export function usePlanningCanvas(deps: PlanningCanvasDeps) {
  const { item, page } = deps;
  const [cutLock, setCutLocked] = useState(false);
  const itemKey = `${item.id}\n${item.doc.created ?? ""}`;
  const acknowledged = () => canvasOf(deps.book());

  const { pending, transactions } = useCanvasOps(item, itemKey, acknowledged);

  const [board] = useState(() => {
    let bound: Bound = { deps, cutLock: false, transactions };

    const cuts = shotFigures({
      pageKey: () => bound.deps.page.key,
      editable: () =>
        planEditable(bound.deps) && !bound.cutLock && !bound.deps.session.get("sending"),
      plan: () => bound.deps.plan(),
      save: (plan) => bound.deps.change({ kind: "board", plan }),
      record: (entry) => undo.record(entry),
    });

    const undo = canvasUndo({
      store: canvasHistory,
      commit: (transaction) => bound.transactions.commit(transaction),
      canvas: () => canvasOf(bound.deps.book()),
      shown: () => {
        const book = bound.deps.book();

        return optimisticCanvas(canvasOf(book), bound.transactions.pending(), book.versions);
      },
      lookup: (items) => canvasLookup(items, bound.deps.book()),
      cuts,
      skipped: () => toast(messages().canvasFigures.undoSkipped),
      now: () => performance.now(),
    });

    const bind = (next: Partial<Bound>) => {
      bound = { ...bound, ...next };
    };

    return { cuts, undo, bind };
  });

  useLayoutEffect(() => {
    board.bind({ deps, transactions });
  });

  useLayoutEffect(() => {
    canvasHistory.open(itemKey);
    board.undo.own();
  }, [board, itemKey]);

  const steps = useSyncExternalStore(canvasHistory.subscribe, canvasHistory.get);

  const history = useMemo<CanvasHistory>(
    () => ({
      undo: () => void board.undo.undo().catch(sendFailed),
      redo: () => void board.undo.redo().catch(sendFailed),
      canUndo: steps.undo.length > 0,
      canRedo: steps.redo.length > 0,
    }),
    [board, steps],
  );

  const canvas = useMemo(
    () => optimisticCanvas(canvasOf(page.book), pending, page.book.versions),
    [page.book, pending],
  );

  function setCutLock(locked: boolean) {
    board.bind({ cutLock: locked });
    setCutLocked(locked);
  }

  const commitCanvas = (
    ops: readonly CanvasOp[],
    options?: { record?: boolean; before?: PlanningCanvas },
  ) => board.undo.commit(ops, { before: canvas, ...options });

  const sendOps = (ops: readonly CanvasOp[], before = canvas) => board.undo.commit(ops, { before });
  const updateShot: ShotFiguresUpdate = board.cuts.update;

  return {
    canvas,
    shownCanvas: () =>
      optimisticCanvas(canvasOf(page.book), transactions.pending(), page.book.versions),
    commitCanvas,
    sendOps,
    waitForOps: transactions.wait,
    settledOps: transactions.settled,
    history,
    updateShot,
    holdShot: board.cuts.hold,
    cutEditing: planEditable(deps) && !cutLock,
    setCutLock,
  };
}
