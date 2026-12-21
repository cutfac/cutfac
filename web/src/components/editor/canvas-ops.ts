import { useLayoutEffect, useSyncExternalStore } from "react";
import { toast, type ExternalToast } from "sonner";

import type { Planning } from "../../../../src/core/planning.ts";
import type { PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import type { ItemDetail } from "../../api.ts";
import { messages } from "../../i18n/index.ts";
import { changePlanning } from "../../lib/legacy-planning.ts";
import { sendFailed } from "../../lib/notify.ts";
import {
  CanvasReloadSuperseded,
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

const reloading = new Map<string, AbortController>();

/**
 * Reloads the item's canvas, aborting a reload of it still running, so a server that stops
 * answering holds at most one of these requests. A reload that a newer one replaced ends then
 * with `CanvasReloadSuperseded`, whatever it answers later; one that succeeds closes the item's
 * couldn't-load toast.
 */
function reloadLatest(itemKey: string, reload: (signal: AbortSignal) => Promise<void>) {
  reloading.get(itemKey)?.abort();
  const controller = new AbortController();
  const { signal } = controller;

  reloading.set(itemKey, controller);

  const superseded = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(new CanvasReloadSuperseded()), { once: true });
  });

  return Promise.race([reload(signal), superseded])
    .then(() => closeNotLoaded(itemKey))
    .finally(() => {
      if (reloading.get(itemKey) === controller) reloading.delete(itemKey);
    });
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

/**
 * The item's canvas transactions, sent to the server one at a time in the order they were made.
 * Every page shown for the item shares them; the newest mount gives them its dependencies.
 */
export function useCanvasOps(
  item: ItemDetail,
  itemKey: string,
  onSaved: (book: Planning) => void,
  onFailed: (signal: AbortSignal) => Promise<void>,
  acknowledged: () => PlanningCanvas,
) {
  const itemId = item.id;
  const reload = () => reloadLatest(itemKey, onFailed);

  const depsFor = (): CanvasTransactionDeps => ({
    send: (ops, signal) => changePlanning(item, { kind: "canvas", ops }, signal),
    acknowledged,
    saved: (book) => {
      onSaved(book);
      recordCanvasOp(itemId);
    },
    refused: async (error) => {
      if (error instanceof CanvasWriteTimedOut)
        showSyncToast(messages().canvasChange.writeTimedOut, () => ({}));
      else sendFailed(error);

      await reload();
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
