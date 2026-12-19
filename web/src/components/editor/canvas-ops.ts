import { useRef, useState } from "react";

import type { Planning } from "../../../../src/core/planning.ts";
import type { CanvasOp } from "../../../../src/core/planningCanvas.ts";
import { api } from "../../api.ts";
import { sendFailed } from "../../lib/notify.ts";

interface QueuedOp {
  readonly op: CanvasOp;
  readonly finish: (ok: boolean) => void;
}

const MAX_OPS = 64;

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

/** Canvas ops go to the server one batch at a time, in the order they were made. */
export function useCanvasOps(
  itemId: string,
  onSaved: (book: Planning) => void,
  onFailed: () => Promise<void>,
) {
  const [pendingOps, setPendingOps] = useState<readonly CanvasOp[]>([]);
  const queueRef = useRef<ReadonlyArray<QueuedOp>>([]);
  const draining = useRef<Promise<void> | undefined>(undefined);

  async function waitForOps() {
    while (draining.current !== undefined) await draining.current;
  }

  async function drainOps() {
    try {
      while (queueRef.current.length > 0) {
        const batch = queueRef.current.slice(0, MAX_OPS);
        const [first, ...rest] = batch;

        if (first === undefined) return;
        const ops: [CanvasOp, ...CanvasOp[]] = [first.op, ...rest.map((entry) => entry.op)];
        let ok = false;

        try {
          onSaved(await api.changePlanning(itemId, { kind: "canvas", ops }));
          recordCanvasOp(itemId);
          ok = true;
        } catch (error) {
          sendFailed(error);
          await onFailed();
        }

        queueRef.current = queueRef.current.slice(batch.length);
        setPendingOps(queueRef.current.map((entry) => entry.op));

        for (const entry of batch) entry.finish(ok);
      }
    } finally {
      draining.current = undefined;

      if (queueRef.current.length > 0) draining.current = drainOps();
    }
  }

  function sendOps(ops: readonly CanvasOp[]): Promise<boolean> {
    if (ops.length === 0) return Promise.resolve(true);
    let remaining = ops.length;
    let failed = false;
    let resolve!: (ok: boolean) => void;

    const result = new Promise<boolean>((done) => {
      resolve = done;
    });

    const finish = (ok: boolean) => {
      if (!ok) failed = true;
      remaining -= 1;

      if (remaining === 0) resolve(!failed);
    };

    queueRef.current = [...queueRef.current, ...ops.map((op) => ({ op, finish }))];
    setPendingOps(queueRef.current.map((entry) => entry.op));

    if (draining.current === undefined) draining.current = drainOps();

    return result;
  }

  return { pendingOps, sendOps, waitForOps };
}
