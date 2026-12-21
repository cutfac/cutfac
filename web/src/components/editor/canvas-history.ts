import { Option, Schema } from "effect";

import { CutFigures, type CutFigure } from "../../../../src/core/cutFigure.ts";
import {
  CanvasItem,
  type CanvasOp,
  type Expected,
  type PlanningCanvas,
} from "../../../../src/core/planningCanvas.ts";
import { firstOps, guards } from "./canvas-guards.ts";
import type { CanvasAck } from "./canvas-transactions.ts";

export interface Placed {
  readonly item: CanvasItem;
  readonly index: number;
}

export interface ItemChange {
  readonly id: string;
  readonly before: Option.Option<Placed>;
  readonly after: Option.Option<Placed>;
  /** The gesture moved the item in the stacking order, so undo and redo put it back by index. */
  readonly restack: boolean;
}

/** Every step has the slot of the command that produced it; slots grow in submission order. */
export interface CanvasEntry {
  readonly kind: "canvas";
  readonly slot: number;
  readonly changes: readonly ItemChange[];
  /** The note whose text this entry wrote, so typing in it stays one step. */
  readonly note: Option.Option<string>;
  /** When the step was submitted. */
  readonly at: number;
}

export interface CutEntry {
  readonly kind: "cut";
  readonly slot: number;
  readonly pageKey: string;
  readonly shotId: string;
  readonly before: readonly CutFigure[];
  readonly after: readonly CutFigure[];
}

export type HistoryEntry = CanvasEntry | CutEntry;

/** A command sent to the server and not yet answered; it keeps its place in the order. */
export interface PendingStep {
  readonly kind: "pending";
  readonly slot: number;
}

export type Step = HistoryEntry | PendingStep;

export type Direction = "undo" | "redo";

/** A step an undo or redo claimed when it was pressed, the stack it came off, and that command's slot. */
export interface Claim {
  readonly from: Direction;
  readonly step: Step;
  readonly by: number;
}

export interface HistoryState {
  readonly undo: readonly Step[];
  readonly redo: readonly Step[];
  /** Steps claimed by undos and redos waiting for their turn to restore them. */
  readonly taken: readonly Claim[];
}

export const opposite = (direction: Direction): Direction =>
  direction === "undo" ? "redo" : "undo";

export const MAX_HISTORY = 100;

export const COALESCE_MS = 1500;

export const emptyHistory: HistoryState = { undo: [], redo: [], taken: [] };

export const sameItem = Schema.toEquivalence(CanvasItem);

export const sameFigures = Schema.toEquivalence(CutFigures);

export const sameContent = (left: CanvasItem, right: CanvasItem) =>
  sameItem({ ...left, rev: 0 }, { ...right, rev: 0 });

export function placedIn(canvas: PlanningCanvas, id: string): Option.Option<Placed> {
  const index = canvas.items.findIndex((item) => item.id === id);
  const item = canvas.items[index];

  return item === undefined ? Option.none() : Option.some({ item, index });
}

/** The same item, rev included: a change by anyone else since gives it a new rev. */
export const samePlaced = (left: Option.Option<Placed>, right: Option.Option<Placed>) =>
  Option.isNone(left) || Option.isNone(right)
    ? Option.isNone(left) && Option.isNone(right)
    : sameItem(left.value.item, right.value.item);

/** The same content in the same place. A rev, the server's or one shown for a pending write, says nothing. */
const sameState = (left: Option.Option<Placed>, right: Option.Option<Placed>) =>
  Option.isNone(left) || Option.isNone(right)
    ? Option.isNone(left) && Option.isNone(right)
    : sameContent(left.value.item, right.value.item) && left.value.index === right.value.index;

/** Whether an answered write changed an item it sent, whether or not that makes an undo step. */
export const changedBoard = ({ sent, before, after }: CanvasAck) =>
  [...firstOps(sent).keys()].some((id) => !sameState(placedIn(before, id), placedIn(after, id)));

const removesRow = ({ before, after }: Omit<ItemChange, "restack">) =>
  Option.isNone(after) && Option.exists(before, ({ item }) => item.kind === "row");

function undoable({ before, after }: ItemChange) {
  if (Option.isNone(before) || Option.isNone(after))
    return Option.exists(
      Option.orElse(before, () => after),
      ({ item }) => item.kind !== "row",
    );

  if (sameState(before, after)) return false;
  const [from, to] = [before.value, after.value];

  return (
    from.item.kind !== "row" || (to.item.kind === "row" && from.item.version === to.item.version)
  );
}

const passed = (expected: Expected, before: Option.Option<Placed>) =>
  "absent" in expected
    ? Option.isNone(before)
    : Option.exists(before, ({ item }) => (item.rev ?? 0) === expected.rev);

const restacks = (sent: readonly CanvasOp[], id: string) =>
  sent.some((op) => op.op === "put" && op.item.id === id && op.index !== undefined);

type Touched = Omit<ItemChange, "restack">;

function entryOf(
  touched: readonly Touched[],
  sent: readonly CanvasOp[],
  at: number,
  slot: number,
): Option.Option<CanvasEntry> {
  if (touched.some(removesRow)) return Option.none();

  const changes = touched.flatMap(({ id, before, after }) => {
    const restack = Option.isSome(before) && Option.isSome(after) && restacks(sent, id);
    const change = { id, before, after, restack };

    return undoable(change) ? [change] : [];
  });

  const [change] = changes;

  if (change === undefined) return Option.none();

  const writesNote =
    changes.length === 1 && sent.every((op) => op.op === "write" && op.id === change.id);

  return Option.some({
    kind: "canvas",
    slot,
    changes,
    note: writesNote ? Option.some(change.id) : Option.none(),
    at,
  });
}

/**
 * What one acknowledged transaction changed: only the items its guards checked, from the canvas
 * the guards were taken from to the server's answer. When that canvas disagrees with a guard the
 * server let through, the item held a change this client never saw, so nothing is recorded; nor is
 * a transaction that removes a row.
 */
export function canvasEntry(ack: CanvasAck, at: number, slot: number): Option.Option<CanvasEntry> {
  const touched = [...guards(ack.sent)].map(([id, expected]) => ({
    id,
    expected,
    before: placedIn(ack.before, id),
    after: placedIn(ack.after, id),
  }));

  if (touched.some(({ expected, before }) => !passed(expected, before))) return Option.none();

  return entryOf(touched, ack.sent, at, slot);
}

/** What a queued write changes on the board as drawn, from the board before it to the one after. */
export function drawnEntry(
  ops: readonly CanvasOp[],
  before: PlanningCanvas,
  after: PlanningCanvas,
  slot: number,
): Option.Option<CanvasEntry> {
  const touched = [...firstOps(ops).keys()].map((id) => ({
    id,
    before: placedIn(before, id),
    after: placedIn(after, id),
  }));

  return entryOf(touched, ops, 0, slot);
}

/** Quick writes to one note join when nothing else changed it between them. */
function coalesce(below: Step | undefined, entry: HistoryEntry) {
  if (below?.kind !== "canvas" || entry.kind !== "canvas") return Option.none<CanvasEntry>();

  if (Option.isNone(below.note) || Option.isNone(entry.note)) return Option.none<CanvasEntry>();

  if (below.note.value !== entry.note.value || entry.at - below.at > COALESCE_MS)
    return Option.none<CanvasEntry>();

  const [first] = below.changes;
  const [last] = entry.changes;

  if (first === undefined || last === undefined || !samePlaced(first.after, last.before))
    return Option.none<CanvasEntry>();

  return Option.some<CanvasEntry>({ ...entry, changes: [{ ...last, before: first.before }] });
}

const withStack = (
  state: HistoryState,
  direction: Direction,
  stack: readonly Step[],
): HistoryState => (direction === "undo" ? { ...state, undo: stack } : { ...state, redo: stack });

/** Keeps the newest answered steps up to the cap; a step still waiting for its answer never counts. */
function trimmed(stack: readonly Step[]) {
  const answered = stack.flatMap((step, index) => (step.kind === "pending" ? [] : [index]));
  const over = answered.length - MAX_HISTORY;

  if (over <= 0) return stack;
  const evicted = new Set(answered.slice(0, over));

  return stack.filter((_, index) => !evicted.has(index));
}

/**
 * A new step that changed the board: the redo steps from before it go, also one a redo pressed
 * after it claimed while this step waited for its answer. A redo pressed before it comes first.
 */
const fresh = (state: HistoryState, slot: number): HistoryState => ({
  undo: trimmed(state.undo),
  redo: state.redo.filter((step) => step.slot > slot),
  taken: state.taken.filter(
    ({ from, step, by }) => from !== "redo" || step.slot > slot || by < slot,
  ),
});

/** Holds a command's place on `direction` the moment it is sent. Nothing is cleared yet. */
export function reserveStep(state: HistoryState, direction: Direction, slot: number): HistoryState {
  return withStack(state, direction, [...state[direction], { kind: "pending", slot }]);
}

const placeholder = (slot: number) => (step: Step) => step.kind === "pending" && step.slot === slot;

function fillIn(
  state: HistoryState,
  direction: Direction,
  slot: number,
  entry: Option.Option<HistoryEntry>,
  gesture: boolean,
): HistoryState {
  const stack = state[direction];
  const at = stack.findIndex(placeholder(slot));

  if (at < 0) {
    const claimed = state.taken.findIndex(({ step }) => placeholder(slot)(step));
    const claim = state.taken[claimed];

    if (claim === undefined) return state;

    const taken = Option.match(entry, {
      onNone: () => state.taken.toSpliced(claimed, 1),
      onSome: (filled) => state.taken.with(claimed, { ...claim, step: filled }),
    });

    return { ...state, taken };
  }

  if (Option.isNone(entry)) return withStack(state, direction, stack.toSpliced(at, 1));
  const joined = gesture ? coalesce(stack[at - 1], entry.value) : Option.none<CanvasEntry>();

  const filled = Option.match(joined, {
    onNone: () => stack.with(at, entry.value),
    onSome: (merged) => stack.toSpliced(at - 1, 2, merged),
  });

  return withStack(state, direction, trimmed(filled));
}

/**
 * Puts the answered command's step in its place, on its stack or with the command that claimed
 * it, or takes the place away when it was refused or records nothing. A new gesture may join
 * quick note writes below it and, once it changed the board, clears the older redo steps, even
 * when it makes no step of its own, as a row's removal doesn't.
 */
export function fillStep(
  state: HistoryState,
  direction: Direction,
  slot: number,
  entry: Option.Option<HistoryEntry>,
  gesture?: { readonly changed: boolean },
): HistoryState {
  const next = fillIn(state, direction, slot, entry, gesture !== undefined);

  return gesture?.changed === true ? fresh(next, slot) : next;
}

/** Records a gesture that applied at once, such as an edit of a cut's figures. */
export function pushEntry(state: HistoryState, entry: HistoryEntry): HistoryState {
  return fresh({ ...state, undo: [...state.undo, entry] }, entry.slot);
}

/** The newest step on `direction`, answered or not: the one an undo or redo pressed now is for. */
export const topStep = (state: HistoryState, direction: Direction) =>
  Option.fromUndefinedOr(state[direction].at(-1));

/** Moves step `slot` off its stack to the command `by` that claimed it. */
export function claimStep(
  state: HistoryState,
  direction: Direction,
  slot: number,
  by: number,
): HistoryState {
  const step = state[direction].find((entry) => entry.slot === slot);

  if (step === undefined) return state;

  return {
    ...withStack(
      state,
      direction,
      state[direction].filter((entry) => entry !== step),
    ),
    taken: [...state.taken, { from: direction, step, by }],
  };
}

/** The claimed step `slot`, once answered; none while it waits, after it was refused or cleared. */
export const claimedEntry = (state: HistoryState, slot: number) =>
  Option.fromUndefinedOr(
    state.taken.flatMap(({ step }) =>
      step.kind !== "pending" && step.slot === slot ? [step] : [],
    )[0],
  );

export const releaseStep = (state: HistoryState, slot: number): HistoryState =>
  state.taken.some(({ step }) => step.slot === slot)
    ? { ...state, taken: state.taken.filter(({ step }) => step.slot !== slot) }
    : state;

export interface HistoryStore {
  readonly get: () => HistoryState;
  readonly update: (change: (state: HistoryState) => HistoryState) => void;
  readonly subscribe: (listener: () => void) => () => void;
  /** Keeps the history while the same item stays open and starts a new generation for another. */
  readonly open: (key: string) => void;
  readonly generation: () => number;
  /** A place id no other step has used; ids grow in the order commands are made. */
  readonly slot: () => number;
}

export function historyStore(): HistoryStore {
  let key: string | undefined;
  let state = emptyHistory;
  let generation = 0;
  let slots = 0;
  const listeners = new Set<() => void>();

  function update(change: (state: HistoryState) => HistoryState) {
    const next = change(state);

    if (next === state) return;
    state = next;

    for (const listener of listeners) listener();
  }

  return {
    get: () => state,
    update,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    open: (next) => {
      if (key === next) return;
      key = next;
      generation += 1;
      update(() => emptyHistory);
    },
    generation: () => generation,
    slot: () => {
      slots += 1;

      return slots;
    },
  };
}

export const canvasHistory = historyStore();

/** Records an edit of a cut's figures, which applies at once, as the newest step. */
export function recordCut(store: HistoryStore, entry: Omit<CutEntry, "kind" | "slot">) {
  const slot = store.slot();

  store.update((state) => pushEntry(state, { kind: "cut", slot, ...entry }));
}
