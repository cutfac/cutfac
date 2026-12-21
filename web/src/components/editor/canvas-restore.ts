import { Option, Predicate } from "effect";

import { frozenArrows } from "../../../../src/core/canvasFigureEdit.ts";
import type { BindLookup } from "../../../../src/core/figureModel.ts";
import type {
  CanvasItem,
  CanvasOp,
  Expected,
  PlanningCanvas,
} from "../../../../src/core/planningCanvas.ts";
import {
  canvasEntry,
  placedIn,
  sameContent,
  sameItem,
  samePlaced,
  type CanvasEntry,
  type Direction,
  type HistoryEntry,
  type HistoryState,
  type ItemChange,
  type Placed,
  type Step,
} from "./canvas-history.ts";
import type { CanvasAck } from "./canvas-transactions.ts";

/** Where arrows on these items attach, for freezing the ends bound to a removed one. */
export type Lookup = (items: readonly CanvasItem[]) => BindLookup;

export interface Restore {
  readonly ops: readonly CanvasOp[];
  /** The entry's changes the board still matches; only these are restored. */
  readonly changes: readonly ItemChange[];
}

const ends = (change: ItemChange, direction: Direction) =>
  direction === "undo"
    ? { from: change.after, to: change.before }
    : { from: change.before, to: change.after };

/** The items with the placed ones taken out and put back at their indexes, lowest first. */
function arranged(items: readonly CanvasItem[], placed: readonly Placed[], out: Set<string>) {
  const list = items.filter((item) => !out.has(item.id));

  for (const { item, index } of placed.toSorted((left, right) => left.index - right.index))
    list.splice(Math.min(index, list.length), 0, item);

  return list;
}

const sameOrder = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((id, index) => right[index] === id);

/** The items an arrow on this side is bound to; a cut counts as its row. */
function boundTo(side: Option.Option<Placed>): readonly string[] {
  return Option.match(side, {
    onNone: () => [],
    onSome: ({ item }) =>
      item.kind === "arrow"
        ? [item.start.bind, item.end.bind].flatMap((bind) =>
            bind === undefined ? [] : [Predicate.isString(bind.to) ? bind.to : bind.to.row],
          )
        : [],
  });
}

/** The items a change binds an arrow to or frees it from, such as one frozen when its target went. */
function rebinds({ before, after }: ItemChange): readonly string[] {
  const [from, to] = [boundTo(before), boundTo(after)];

  return [...from.filter((id) => !to.includes(id)), ...to.filter((id) => !from.includes(id))];
}

/**
 * The entry's changes the board still matches. A change that binds or frees an arrow follows the
 * entry's change of the item it points at: when that one no longer matches, neither restores.
 */
function stillMatching(entry: CanvasEntry, canvas: PlanningCanvas, direction: Direction) {
  const matching = entry.changes.filter((change) =>
    samePlaced(placedIn(canvas, change.id), ends(change, direction).from),
  );

  const lost = new Set(
    entry.changes.flatMap((change) => (matching.includes(change) ? [] : [change.id])),
  );

  return matching.filter((change) => !rebinds(change).some((id) => lost.has(id)));
}

/**
 * One transaction that brings the entry's other side back, each op guarded by the rev the board
 * had when it was built. Content and position come back in the current stacking; only an item the
 * gesture restacked, or one that comes back from deletion, is placed by its index. When that
 * changes the order of items already on the board, they first go to the end, then each lands in
 * place lowest first, so every put sees the list the next one expects.
 */
export function restoreOps(
  entry: CanvasEntry,
  canvas: PlanningCanvas,
  direction: Direction,
  lookup: Lookup,
): Option.Option<Restore> {
  const changes = stillMatching(entry, canvas, direction);

  if (changes.length === 0) return Option.none();
  const revs = new Map(canvas.items.map((item) => [item.id, item.rev ?? 0]));
  const guard = (id: string): Expected => ({ rev: revs.get(id) ?? 0 });
  const removed: CanvasItem[] = [];
  const placed: Placed[] = [];
  const kept = new Map<string, CanvasItem>();
  const rows: CanvasOp[] = [];

  for (const change of changes) {
    const { to } = ends(change, direction);
    const now = placedIn(canvas, change.id);

    if (Option.isNone(to)) {
      if (Option.isSome(now)) removed.push(now.value.item);
    } else if (to.value.item.kind === "row") {
      const { id, x, y } = to.value.item;
      rows.push({ op: "move", id, x, y, expected: guard(id) });
    } else if (change.restack || Option.isNone(now)) placed.push(to.value);
    else kept.set(change.id, to.value.item);
  }

  const gone = new Set(removed.map((item) => item.id));
  const moved = new Set(placed.map(({ item }) => item.id));

  const desired = arranged(canvas.items, placed, new Set([...gone, ...moved])).map(
    (item) => kept.get(item.id) ?? item,
  );

  const frozen = frozenArrows(desired, [...gone], lookup([...desired, ...removed]));
  const final = desired.map((item) => frozen.find((arrow) => arrow.id === item.id) ?? item);
  const position = new Map(final.map((item, index) => [item.id, index]));

  const reordered = !sameOrder(
    final.flatMap((item) => (revs.has(item.id) ? [item.id] : [])),
    canvas.items.flatMap((item) => (gone.has(item.id) ? [] : [item.id])),
  );

  const back = final.filter((item) => moved.has(item.id));

  const put = (item: CanvasItem, index?: number): CanvasOp => ({
    op: "put",
    item,
    ...(index !== undefined && { index }),
    expected: revs.has(item.id) ? guard(item.id) : { absent: true },
  });

  const ops: CanvasOp[] = [
    ...removed.map((item): CanvasOp => ({ op: "remove", id: item.id, expected: guard(item.id) })),
    ...(reordered
      ? back.flatMap((item) => (revs.has(item.id) ? [put(item, canvas.items.length)] : []))
      : []),
    ...back.map((item) =>
      reordered || !revs.has(item.id) ? put(item, position.get(item.id)) : put(item),
    ),
    ...final.flatMap((item) => (kept.has(item.id) ? [put(item)] : [])),
    ...frozen.flatMap((arrow) => (moved.has(arrow.id) || kept.has(arrow.id) ? [] : [put(arrow)])),
    ...rows,
  ];

  return Option.some({ ops, changes });
}

/**
 * The board as an undo drawn behind queued ones sees it. An item a queued write drew shows a rev
 * the server hasn't given yet; it stands for the side the entry expects when it shows that side's
 * content, so an undo or redo drawn after another restores on top of it.
 */
export function drawnAs(
  canvas: PlanningCanvas,
  entry: CanvasEntry,
  direction: Direction,
): PlanningCanvas {
  const expects = new Map(
    entry.changes.flatMap((change) =>
      Option.match(ends(change, direction).from, {
        onNone: () => [],
        onSome: ({ item }) => [[change.id, item] as const],
      }),
    ),
  );

  return {
    ...canvas,
    items: canvas.items.map((item) => {
      const side = expects.get(item.id);

      return side !== undefined && (item.rev ?? 0) < 0 && sameContent(item, side) ? side : item;
    }),
  };
}

/**
 * The restored entry, its restored side now the server's answer with its new revs. It also takes
 * what the restore changed beyond the entry, such as the arrows it froze when it took their target
 * away, each as the guarded acknowledgement recorded it, so the opposite step puts them back.
 */
export function landedEntry(
  entry: CanvasEntry,
  changes: readonly ItemChange[],
  direction: Direction,
  ack: CanvasAck,
  slot: number,
): CanvasEntry {
  const restored = changes.map((change) => {
    const now = placedIn(ack.after, change.id);

    return direction === "undo" ? { ...change, before: now } : { ...change, after: now };
  });

  const ids = new Set(changes.map(({ id }) => id));

  const effects = Option.match(canvasEntry(ack, entry.at, slot), {
    onNone: () => [],
    onSome: (made) =>
      made.changes.flatMap((change) => {
        if (ids.has(change.id)) return [];

        return [
          direction === "undo" ? { ...change, before: change.after, after: change.before } : change,
        ];
      }),
  });

  return { ...entry, slot, changes: [...restored, ...effects] };
}

/**
 * A restored item is back in a state other steps recorded, under a new rev. Those steps take the
 * new rev, so the next undo or redo still finds the item as it expects.
 */
export function retarget(
  state: HistoryState,
  changes: readonly ItemChange[],
  direction: Direction,
  after: PlanningCanvas,
): HistoryState {
  const swaps = changes.flatMap((change) => {
    const { to } = ends(change, direction);
    const now = placedIn(after, change.id);

    return Option.isSome(to) && Option.isSome(now)
      ? [{ old: to.value.item, now: now.value.item }]
      : [];
  });

  if (swaps.length === 0) return state;

  const swap = (side: Option.Option<Placed>) =>
    Option.map(side, (placed) => {
      const hit = swaps.find(({ old }) => sameItem(old, placed.item));

      return hit === undefined ? placed : { ...placed, item: hit.now };
    });

  const moved = (step: Step): Step =>
    step.kind === "canvas"
      ? {
          ...step,
          changes: step.changes.map((change) => ({
            ...change,
            before: swap(change.before),
            after: swap(change.after),
          })),
        }
      : step;

  return {
    undo: state.undo.map(moved),
    redo: state.redo.map(moved),
    taken: state.taken.map((claim) => ({ ...claim, step: moved(claim.step) })),
  };
}

export type { HistoryEntry };
