import type { CanvasChangeRecord } from "../../../src/core/canvasChange.ts";
import type { PlanVersion } from "../../../src/core/planning.ts";
import { timingEnabled } from "./paint-timing.ts";

export interface PlanningAcceptedDetail {
  readonly feedbackId?: string;
  readonly requestKey?: string;
}

interface PlanningRevision {
  readonly revision: number;
  readonly start: number;
  result: { version: string | undefined; change: number | undefined } | undefined;
  receipt?: "result" | "local";
  nodes?: number;
  painted?: number;
}

interface PlanningSnapshot {
  readonly revision?: number;
  readonly versions: readonly Pick<PlanVersion, "id" | "manual">[];
  readonly canvasChanges?: readonly Pick<CanvasChangeRecord, "revision">[];
}

interface CanvasView {
  readonly document: EventTarget & Pick<Document, "hidden">;
  readonly performance: Pick<Performance, "timeOrigin">;
  readonly requestAnimationFrame: typeof requestAnimationFrame;
}

export function createPlanningTiming(enabled: () => boolean) {
  const items = new Map<string, PlanningRevision>();
  let edit: number | undefined;

  function observe(item: string, revision: number) {
    const latest = items.get(item);

    if (latest && latest.revision >= revision) return latest;

    const current: PlanningRevision = {
      revision,
      start: performance.now(),
      result: latest?.result,
    };

    items.set(item, current);

    return current;
  }

  function startPlanningSend(): number {
    return enabled() ? performance.now() : 0;
  }

  function notePlanningFlushed(start: number): void {
    if (!enabled()) return;
    performance.measure("cutfac:planning:flush", { start, end: performance.now() });
  }

  function notePlanningAccepted(start: number, detail: PlanningAcceptedDetail): void {
    if (!enabled()) return;
    performance.measure("cutfac:planning:intake", {
      start,
      end: performance.now(),
      detail: {
        ...(detail.feedbackId !== undefined && { feedbackId: detail.feedbackId }),
        ...(detail.requestKey !== undefined && { requestKey: detail.requestKey }),
      },
    });
  }

  function display(item: string, state: PlanningRevision) {
    if (state.receipt !== "result" || state.painted === undefined) return;

    performance.measure("cutfac:planning:display", {
      start: state.start,
      end: state.painted,
      detail: { item, revision: state.revision, nodes: state.nodes },
    });
  }

  function notePlanningReceived(item: string, revision: number): void {
    if (!enabled()) return;

    const state = observe(item, revision);

    if (state.revision !== revision || state.receipt) return;
    state.receipt = "result";
    performance.mark("cutfac:planning:received", {
      startTime: state.start,
      detail: { item, revision },
    });
    display(item, state);
  }

  function notePlanningBook(item: string, book: PlanningSnapshot): void {
    if (!enabled()) return;
    const revision = book.revision ?? 0;
    const state = observe(item, revision);

    if (state.revision !== revision || state.receipt) return;
    const previous = state.result;
    const version = book.versions.findLast((entry) => !entry.manual)?.id;
    const change = book.canvasChanges?.at(-1)?.revision;
    state.result = { version, change };

    // Drafts, manual versions, moves and undo also advance the book's revision.
    if (
      book.revision === undefined ||
      (previous && previous.version === version && previous.change === change)
    ) {
      state.receipt = "local";

      return;
    }

    notePlanningReceived(item, revision);
  }

  function notePlanningShown(
    item: string,
    revision: number,
    nodes: number,
    view: CanvasView = globalThis,
  ) {
    if (!enabled()) return;

    const state = observe(item, revision);

    if (state.revision !== revision || state.receipt === "local" || state.nodes !== undefined)
      return;

    function paint() {
      if (items.get(item) !== state || state.nodes !== undefined) return;
      state.nodes = nodes;
      const offset = view.performance.timeOrigin - performance.timeOrigin;

      // A detached canvas paints on its own window's clock, even when the opener is hidden.
      view.requestAnimationFrame(() => {
        view.requestAnimationFrame((painted) => {
          if (!enabled()) return;
          state.painted = painted + offset;
          display(item, state);
        });
      });
    }

    const doc = view.document;

    if (!doc?.hidden) return paint();
    doc.addEventListener("visibilitychange", paint, { once: true });

    return () => doc.removeEventListener("visibilitychange", paint);
  }

  function noteCanvasEdit(): void {
    if (!enabled()) return;
    edit = performance.now();
  }

  function clearCanvasEdit(): void {
    if (!enabled()) return;
    edit = undefined;
  }

  function noteCanvasCommitted(nodes: number): void {
    const start = edit;

    if (!enabled() || start === undefined) return;
    edit = undefined;
    requestAnimationFrame(() => {
      requestAnimationFrame((painted) => {
        if (!enabled()) return;
        performance.measure("cutfac:canvas:edit", {
          start,
          end: painted,
          detail: { nodes },
        });
      });
    });
  }

  return {
    startPlanningSend,
    notePlanningFlushed,
    notePlanningAccepted,
    notePlanningBook,
    notePlanningReceived,
    notePlanningShown,
    noteCanvasEdit,
    clearCanvasEdit,
    noteCanvasCommitted,
  };
}

const timing = createPlanningTiming(() => timingEnabled);

export const {
  startPlanningSend,
  notePlanningFlushed,
  notePlanningAccepted,
  notePlanningBook,
  notePlanningReceived,
  notePlanningShown,
  noteCanvasEdit,
  clearCanvasEdit,
  noteCanvasCommitted,
} = timing;
