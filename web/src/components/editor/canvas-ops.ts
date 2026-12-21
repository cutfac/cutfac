import { useLayoutEffect, useSyncExternalStore } from "react";

import type { Planning } from "../../../../src/core/planning.ts";
import type { PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import { api } from "../../api.ts";
import { sendFailed } from "../../lib/notify.ts";
import { itemTransactions, type CanvasTransactionDeps } from "./canvas-transactions.ts";

const userOps = new Map<string, number>();

const userOpsListeners = new Set<() => void>();

export function canvasUserOps(itemId: string) {
  return userOps.get(itemId) ?? 0;
}

export function subscribeCanvasUserOps(listener: () => void) {
  userOpsListeners.add(listener);

  return () => {
    userOpsListeners.delete(listener);
  };
}

function recordCanvasOp(itemId: string) {
  userOps.set(itemId, (userOps.get(itemId) ?? 0) + 1);

  for (const listener of userOpsListeners) listener();
}

const transactionsFor = itemTransactions();

/**
 * The item's canvas transactions, sent to the server one at a time in the order they were made.
 * Every page shown for the item shares them; the newest mount gives them its dependencies.
 */
export function useCanvasOps(
  itemId: string,
  itemKey: string,
  onSaved: (book: Planning) => void,
  onFailed: () => Promise<void>,
  acknowledged: () => PlanningCanvas,
) {
  const depsFor = (): CanvasTransactionDeps => ({
    send: (ops) => api.changePlanning(itemId, { kind: "canvas", ops }),
    acknowledged,
    saved: (book) => {
      onSaved(book);
      recordCanvasOp(itemId);
    },
    refused: async (error) => {
      sendFailed(error);
      await onFailed();
    },
  });

  const transactions = transactionsFor(itemKey, depsFor());
  const pending = useSyncExternalStore(transactions.subscribe, transactions.pending);

  useLayoutEffect(() => {
    transactions.bind(depsFor());
  });

  return { pending, transactions };
}
