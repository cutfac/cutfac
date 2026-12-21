import { Option } from "effect";

import type { CutFigure } from "../../../../src/core/cutFigure.ts";
import type { CanvasOp, PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import type { Drawn, Project } from "./canvas-guards.ts";
import {
  canvasEntry,
  changedBoard,
  claimedEntry,
  claimStep,
  drawnEntry,
  fillStep,
  opposite,
  recordCut,
  releaseStep,
  reserveStep,
  sameFigures,
  topStep,
  type CanvasEntry,
  type CutEntry,
  type Direction,
  type HistoryState,
  type HistoryStore,
} from "./canvas-history.ts";
import {
  drawnAs,
  landedEntry,
  restoreOps,
  retarget,
  type Lookup,
  type Restore,
} from "./canvas-restore.ts";
import type { CanvasTransaction } from "./canvas-transactions.ts";

export interface CutRestore {
  readonly pageKey: () => string;
  /** The cut's figures on the latest plan, or none when it cannot be edited now. */
  readonly figures: (shotId: string) => Option.Option<readonly CutFigure[]>;
  readonly apply: (shotId: string, figures: readonly CutFigure[]) => boolean;
}

export interface CanvasUndoDeps {
  readonly store: HistoryStore;
  /** Queues a transaction behind every one committed before it. */
  readonly commit: (transaction: CanvasTransaction) => Promise<boolean>;
  /** The latest canvas the server acknowledged. */
  readonly canvas: () => PlanningCanvas;
  /** The board as drawn now, the queued writes on top. */
  readonly shown: () => PlanningCanvas;
  readonly lookup: Lookup;
  readonly cuts: CutRestore;
  readonly skipped: () => void;
  readonly now: () => number;
}

const opsOf = (restore: Option.Option<Restore>) =>
  Option.match(restore, { onNone: () => [], onSome: ({ ops }) => ops });

/**
 * Undo and redo for one open item. Every command takes its place in the order when it is made: a
 * gesture reserves its step at once, and an undo or redo claims the newest step right away and
 * restores it in its turn, after only the transactions made before it. The history it writes is
 * the one open when `own` ran; once another item opens, its writes still save but record nothing,
 * and its undo and redo do nothing.
 */
export function canvasUndo(deps: CanvasUndoDeps) {
  const { store } = deps;
  let owner = Option.none<number>();

  const owned = () => Option.filter(owner, (generation) => generation === store.generation());

  /** Changes the history only while the item a command was made on is still open. */
  function within(generation: number, change: (state: HistoryState) => HistoryState) {
    if (store.generation() === generation) store.update(change);
  }

  /** A step holds its place from submission; the server's answer fills it or takes it away. */
  function commit(
    ops: readonly CanvasOp[],
    options?: { readonly record?: boolean; readonly before?: PlanningCanvas },
  ) {
    const generation = owned();
    const before = options?.before ?? deps.shown();

    if (options?.record === false || ops.length === 0 || Option.isNone(generation))
      return deps.commit({ ops, before });

    const slot = store.slot();
    const at = deps.now();
    store.update((state) => reserveStep(state, "undo", slot));

    return deps
      .commit({
        ops,
        tag: slot,
        before,
        acknowledged: (ack) =>
          within(generation.value, (state) =>
            fillStep(state, "undo", slot, canvasEntry(ack, at, slot), {
              changed: changedBoard(ack),
            }),
          ),
      })
      .finally(() =>
        within(generation.value, (state) => fillStep(state, "undo", slot, Option.none())),
      );
  }

  function record(entry: Omit<CutEntry, "kind" | "slot">) {
    if (Option.isSome(owned())) recordCut(store, entry);
  }

  function restoreCut(entry: CutEntry, direction: Direction) {
    const [from, to] =
      direction === "undo" ? [entry.after, entry.before] : [entry.before, entry.after];

    return (
      entry.pageKey === deps.cuts.pageKey() &&
      Option.exists(deps.cuts.figures(entry.shotId), (current) => sameFigures(current, from)) &&
      deps.cuts.apply(entry.shotId, to)
    );
  }

  /**
   * The claimed step drawn as undone, from its entry or from the queued write it waits on, on top
   * of the undos and redos drawn before it.
   */
  function inverse(
    claim: number,
    direction: Direction,
    shown: PlanningCanvas,
    drawn: readonly Drawn[],
  ) {
    const restored = (entry: CanvasEntry, side: Direction) =>
      opsOf(restoreOps(entry, drawnAs(shown, entry, side), side, deps.lookup));

    const entry = claimedEntry(store.get(), claim);

    if (Option.isSome(entry))
      return entry.value.kind === "canvas" ? restored(entry.value, direction) : [];

    const write = drawn.find(({ tag }) => Option.contains(tag, claim));

    if (write === undefined) return [];

    return Option.match(drawnEntry(write.ops, write.before, write.after, claim), {
      onNone: () => [],
      onSome: (pending) => restored(pending, "undo"),
    });
  }

  async function run(direction: Direction) {
    const generation = owned();
    const top = topStep(store.get(), direction);

    if (Option.isNone(generation) || Option.isNone(top)) return false;
    const claim = top.value.slot;
    const slot = store.slot();
    const lands = opposite(direction);
    let restoring = Option.none<{ readonly entry: CanvasEntry; readonly restore: Restore }>();
    let prepared = Option.none<readonly CanvasOp[]>();
    let skipped = false;

    store.update((state) => reserveStep(claimStep(state, direction, claim, slot), lands, slot));

    const project: Project = (shown, drawn) => {
      if (store.generation() !== generation.value) return [];

      return Option.getOrElse(prepared, () => inverse(claim, direction, shown, drawn));
    };

    const prepare = (acknowledged: PlanningCanvas): readonly CanvasOp[] => {
      if (store.generation() !== generation.value) return [];
      const claimed = claimedEntry(store.get(), claim);
      store.update((state) => releaseStep(state, claim));

      if (Option.isNone(claimed)) {
        prepared = Option.some([]);

        return [];
      }

      const entry = claimed.value;

      if (entry.kind === "cut") {
        if (restoreCut(entry, direction))
          store.update((state) => fillStep(state, lands, slot, Option.some({ ...entry, slot })));
        else skipped = true;

        prepared = Option.some([]);

        return [];
      }

      const restore = restoreOps(entry, acknowledged, direction, deps.lookup);
      restoring = Option.map(restore, (value) => ({ entry, restore: value }));
      skipped = Option.isNone(restore);
      prepared = Option.some(opsOf(restore));

      return opsOf(restore);
    };

    await deps.commit({
      ops: [],
      project,
      tag: slot,
      before: deps.shown(),
      prepare,
      acknowledged: (ack) => {
        if (Option.isNone(restoring)) return;
        const { entry, restore } = restoring.value;
        const landed = landedEntry(entry, restore.changes, direction, ack, slot);

        within(generation.value, (state) =>
          fillStep(
            retarget(state, restore.changes, direction, ack.after),
            lands,
            slot,
            Option.some(landed),
          ),
        );
      },
    });

    within(generation.value, (state) =>
      fillStep(releaseStep(state, claim), lands, slot, Option.none()),
    );

    if (skipped && store.generation() === generation.value) deps.skipped();

    return true;
  }

  return {
    commit,
    record,
    /** Binds this controller to the history open now; call right after opening its item. */
    own: () => {
      owner = Option.some(store.generation());
    },
    undo: () => run("undo"),
    redo: () => run("redo"),
  };
}

export type CanvasUndo = ReturnType<typeof canvasUndo>;
