import { readStored } from "./storage.ts";

export type PaintCause = "drag" | "edit" | "history" | "agent" | "switch" | "seek";

export type PaintKind = "poster" | "thumbnail" | "unverified" | "cached" | "native" | "exact";

export const confirmsFrame = (kind: PaintKind) =>
  kind === "cached" || kind === "exact" || kind === "native";

export const timingEnabled: boolean = readStored("cutfac.timing") === "1";

const LIMIT = 10_000;

const pending = new Map<PaintCause, { start: number; first: boolean }>();

export function markCause(cause: PaintCause, start: number = performance.now()): void {
  if (!timingEnabled) return;

  if (cause === "agent" && (pending.has("edit") || pending.has("history") || pending.has("drag")))
    return;
  const now = performance.now();
  const existing = pending.get(cause);

  if (cause === "drag" && existing && now - existing.start < LIMIT) return;
  pending.set(cause, { start, first: false });
}

const ECHO = 3_000;

const localRevisions = new Map<string, number>();

let localSaves = 0;

export function trackLocalSave<T>(work: Promise<T>): Promise<T> {
  if (!timingEnabled) return work;
  localSaves += 1;

  return work.finally(() => {
    localSaves -= 1;
  });
}

export function noteLocalRevision(revision: string): void {
  if (!timingEnabled) return;
  const now = performance.now();

  for (const [known, at] of localRevisions) if (now - at > ECHO) localRevisions.delete(known);
  localRevisions.set(revision, now);
}

export function markAgent(revision: string): void {
  if (!timingEnabled || localSaves > 0) return;
  const noted = localRevisions.get(revision);
  localRevisions.delete(revision);

  if (noted !== undefined && performance.now() - noted <= ECHO) return;
  markCause("agent");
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
      emit(cause, "first", entry.start, now, kind);
      entry.first = true;
    }

    if (confirmsFrame(kind)) {
      emit(cause, "exact", entry.start, now, kind);
      pending.delete(cause);
    }
  }
}

function emit(
  cause: PaintCause,
  phase: "first" | "exact",
  start: number,
  end: number,
  kind: PaintKind,
): void {
  performance.measure(`cutfac:${cause}:${phase}`, { start, end, detail: { kind } });
  // rAF runs before a frame's paint, so the second callback after this paint marks the frame that displays it.
  requestAnimationFrame(() => {
    requestAnimationFrame((shown) => {
      performance.measure(`cutfac:${cause}:${phase}-shown`, {
        start,
        end: shown,
        detail: { kind },
      });
    });
  });
}

const INPUT_EVENTS = new Set(["pointerdown", "keydown", "click"]);

const observeInput = () => {
  if (
    typeof PerformanceObserver === "undefined" ||
    typeof PerformanceEventTiming === "undefined" ||
    !PerformanceObserver.supportedEntryTypes.includes("event")
  )
    return;

  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (!(entry instanceof PerformanceEventTiming) || !INPUT_EVENTS.has(entry.name)) continue;
      performance.measure(`cutfac:input:${entry.name}`, {
        start: entry.startTime,
        end: entry.startTime + entry.duration,
        detail: { kind: "event" },
      });
    }
  });

  const options: PerformanceObserverInit & { durationThreshold: number } = {
    type: "event",
    durationThreshold: 16,
  };

  observer.observe(options);
};

if (timingEnabled) observeInput();

export function notePlan(start: number, reused: number, shots: number): void {
  if (!timingEnabled) return;
  performance.measure("cutfac:plan", {
    start,
    end: performance.now(),
    detail: { reused, shots },
  });
}
