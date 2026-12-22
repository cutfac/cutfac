import { Schema } from "effect";
import { useLayoutEffect, useSyncExternalStore } from "react";
import { toast, type ExternalToast } from "sonner";

import { CanvasChangeRecord } from "../../../../src/core/canvasChange.ts";
import type { Planning } from "../../../../src/core/planning.ts";
import { canvasOf, type PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import { api, type ItemDetail } from "../../api.ts";
import { messages } from "../../i18n/index.ts";
import { itemStore, StaleWrite } from "../../lib/item-store.ts";
import { sendFailed, STALE_WRITE_TOAST } from "../../lib/notify.ts";
import { bookOf, writePlanning } from "../../lib/planning-lane.ts";
import { reGuard, sameCanvasItems, sameTouched } from "./canvas-guards.ts";
import {
  CanvasItemChanged,
  CanvasWriteTimedOut,
  itemTransactions,
  type CanvasTransactionDeps,
} from "./canvas-transactions.ts";

/**
 * The newest toast about a write the server didn't answer or a canvas that didn't load. Each one
 * gets its own id, since sonner merges toasts that share one and drops a new one with an old one
 * still leaving.
 */
const syncToast = { generation: 0 };

const syncToastId = (generation: number) => `canvas-sync-${generation}`;

/** Shows a sync toast in place of the last one and returns its generation. */
function showSyncToast(message: string, options: (generation: number) => ExternalToast) {
  toast.dismiss(syncToastId(syncToast.generation));
  syncToast.generation += 1;
  const { generation } = syncToast;

  toast.error(message, { ...options(generation), id: syncToastId(generation) });

  return generation;
}

const currentSyncToast = (generation: number) => generation === syncToast.generation;

function closeSyncToast(generation: number) {
  if (currentSyncToast(generation)) toast.dismiss(syncToastId(generation));
}

/** The generation of the couldn't-load toast each item showed last. */
const notLoadedToasts = new Map<string, number>();

function closeNotLoaded(itemKey: string) {
  const generation = notLoadedToasts.get(itemKey);

  if (generation === undefined) return;
  notLoadedToasts.delete(itemKey);
  closeSyncToast(generation);
}

/** Says the item's latest canvas didn't load, until a reload of it succeeds. */
function showNotLoaded(itemKey: string, reload: () => Promise<void>): () => void {
  const t = messages().canvasChange;
  const existing = notLoadedToasts.get(itemKey);

  if (existing !== undefined && currentSyncToast(existing)) return () => closeNotLoaded(itemKey);

  const generation = showSyncToast(t.notLoaded, (shown) => ({
    duration: Number.POSITIVE_INFINITY,
    closeButton: true,
    action: {
      label: t.reload,
      onClick: (event) => {
        event.preventDefault();

        if (currentSyncToast(shown)) reload().catch(() => {});
      },
    },
  }));

  notLoadedToasts.set(itemKey, generation);

  return () => closeNotLoaded(itemKey);
}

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

const sameRecord = Schema.toEquivalence(CanvasChangeRecord);

export async function undoAgentCanvas(item: ItemDetail, feedback: string) {
  const record = (book: Planning) =>
    book.canvasChanges?.findLast((entry) => entry.feedback === feedback);

  const original = bookOf(item);
  const seen = record(original);
  await itemStore(item.id, item).settled();
  await writePlanning(item, (book, ifMatch, signal) => {
    const current = record(book);

    if (
      !seen ||
      !current ||
      !sameRecord(seen, current) ||
      !sameCanvasItems(
        seen.entries.map(({ id }) => id),
        canvasOf(original),
        canvasOf(book),
      )
    )
      throw new StaleWrite();

    return api.changePlanning(item.id, { kind: "canvas-undo", feedback }, signal, ifMatch);
  });
}

/**
 * The item's canvas transactions, sent to the server one at a time in the order they were made.
 * Every page shown for the item shares them; the newest mount gives them its dependencies.
 */
export function useCanvasOps(
  item: ItemDetail,
  itemKey: string,
  acknowledged: () => PlanningCanvas,
) {
  const itemId = item.id;
  const store = itemStore(itemId, item);
  const reload = () => store.refresh().then(() => closeNotLoaded(itemKey));

  const depsFor = (): CanvasTransactionDeps => ({
    send: async (ops, signal, seen) => {
      let before = seen;
      let sent = ops;

      const book = await writePlanning(
        item,
        (current, ifMatch) => {
          before = canvasOf(current);

          if (!sameTouched(ops, seen, before)) throw new StaleWrite();
          sent = reGuard(ops, seen, before);

          return api.changePlanning(itemId, { kind: "canvas", ops: sent }, signal, ifMatch);
        },
        {
          signal,
          matches: (answer, current) => sameTouched(ops, canvasOf(answer), canvasOf(current)),
        },
      );

      if (!book) return;
      recordCanvasOp(itemId);

      return { sent, before, after: canvasOf(book) };
    },
    acknowledged,
    settled: store.settled,
    refused: async (error) => {
      if (error instanceof CanvasWriteTimedOut)
        showSyncToast(messages().canvasChange.writeTimedOut, () => ({}));
      else if (error instanceof CanvasItemChanged)
        toast.error(messages().canvasChange.changedOnBoard, STALE_WRITE_TOAST);
      else sendFailed(error);

      if (!(error instanceof StaleWrite)) await reload();
    },
    reloadFailed: () => showNotLoaded(itemKey, reload),
  });

  const transactions = transactionsFor(itemKey, depsFor());
  const pending = useSyncExternalStore(transactions.subscribe, transactions.pending);

  useLayoutEffect(() => {
    transactions.bind(depsFor());
  });

  return { pending, transactions };
}
