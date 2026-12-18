import { readStored } from "./storage.ts";

export type PaintCause = "drag" | "edit" | "history" | "agent" | "switch" | "seek";

export type PaintKind = "poster" | "thumbnail" | "cached" | "exact";

export const timingEnabled: boolean = readStored("cutfac.timing") === "1";

const LIMIT = 10_000;

const pending = new Map<PaintCause, { start: number; first: boolean }>();

export function markCause(cause: PaintCause): void {
  if (!timingEnabled) return;

  if (cause === "agent" && (pending.has("edit") || pending.has("history") || pending.has("drag")))
    return;
  const now = performance.now();
  const existing = pending.get(cause);

  if (cause === "drag" && existing && now - existing.start < LIMIT) return;
  pending.set(cause, { start: now, first: false });
}

export function cancelCause(cause: PaintCause): void {
  if (!timingEnabled) return;
  pending.delete(cause);
}

export function notePainted(kind: PaintKind): void {
  if (!timingEnabled) return;
  const now = performance.now();

  for (const [cause, entry] of pending) {
    if (now - entry.start > LIMIT) {
      pending.delete(cause);
      continue;
    }

    if (!entry.first) {
      performance.measure(`cutfac:${cause}:first`, {
        start: entry.start,
        end: now,
        detail: { kind },
      });
      entry.first = true;
    }

    if (kind === "cached" || kind === "exact") {
      performance.measure(`cutfac:${cause}:exact`, {
        start: entry.start,
        end: now,
        detail: { kind },
      });
      pending.delete(cause);
    }
  }
}

export function notePlan(start: number, reused: number, shots: number): void {
  if (!timingEnabled) return;
  performance.measure("cutfac:plan", {
    start,
    end: performance.now(),
    detail: { reused, shots },
  });
}
