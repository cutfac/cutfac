import { Option, Result, Schema } from "effect";

import {
  applyCanvasOps,
  CanvasItem,
  type CanvasOp,
  type Expected,
  type PlanningCanvas,
} from "../../../../src/core/planningCanvas.ts";

export const sameItem = Schema.toEquivalence(CanvasItem);

export const sameContent = (left: CanvasItem, right: CanvasItem) =>
  sameItem({ ...left, rev: 0 }, { ...right, rev: 0 });

type Targeted = Exclude<CanvasOp, { op: "add" | "show" }>;

export const opId = (op: CanvasOp) => ("item" in op ? op.item.id : op.id);

const guardOf = (op: CanvasOp) => (op.op === "add" || op.op === "show" ? undefined : op.expected);

function withExpected(op: Targeted, expected: Expected | undefined): CanvasOp {
  const { expected: _, ...rest } = op;

  return expected === undefined ? rest : { ...rest, expected };
}

const unguarded = (op: CanvasOp) =>
  op.op === "add" || op.op === "show" ? op : withExpected(op, undefined);

/** An item read from the board may carry the rev shown for a pending write; the server stamps its own. */
function served(op: CanvasOp): CanvasOp {
  if ((op.op !== "add" && op.op !== "put") || (op.item.rev ?? 0) >= 0) return op;
  const { rev: _, ...item } = op.item;

  return { ...op, item };
}

/** Each item's first op in a transaction: the one that carries its guard. */
export function firstOps(ops: readonly CanvasOp[]): ReadonlyMap<string, CanvasOp> {
  const first = new Map<string, CanvasOp>();

  for (const op of ops) if (!first.has(opId(op))) first.set(opId(op), op);

  return first;
}

export function sameTouched(
  ops: readonly CanvasOp[],
  seen: PlanningCanvas,
  current: PlanningCanvas,
) {
  return sameCanvasItems(firstOps(ops).keys(), seen, current);
}

export function sameCanvasItems(
  ids: Iterable<string>,
  seen: PlanningCanvas,
  current: PlanningCanvas,
) {
  const before = new Map(seen.items.map((item) => [item.id, item]));
  const after = new Map(current.items.map((item) => [item.id, item]));

  for (const id of ids) {
    const old = before.get(id);
    const fresh = after.get(id);

    if (old && fresh ? !sameContent(old, fresh) : old !== fresh) return false;
  }

  return true;
}

/** Only after proving every touched item is unchanged. Keep absence and row-version guards. */
export function reGuard(
  ops: readonly [CanvasOp, ...CanvasOp[]],
  seen: PlanningCanvas,
  current: PlanningCanvas,
) {
  const original = new Map(seen.items.map((item) => [item.id, item.rev ?? 0]));
  const revs = new Map(current.items.map((item) => [item.id, item.rev ?? 0]));

  const fresh = (op: CanvasOp) => {
    if (op.op === "add" || op.op === "show" || !op.expected || "absent" in op.expected) return op;
    const rev = revs.get(opId(op));

    return rev === undefined || original.get(opId(op)) !== op.expected.rev
      ? op
      : withExpected(op, { rev });
  };

  const [first, ...rest] = ops;

  return [fresh(first), ...rest.map(fresh)] as const;
}

/** The guard on each item a sent transaction changed. */
export function guards(sent: readonly CanvasOp[]): ReadonlyMap<string, Expected> {
  const result = new Map<string, Expected>();

  for (const [id, op] of firstOps(sent)) {
    const expected = guardOf(op);

    if (expected !== undefined) result.set(id, expected);
  }

  return result;
}

/** The server rev of this client's own write that the board showed as `rev`, while it is current. */
export type Resolve = (id: string, rev: number) => Option.Option<number>;

function firstGuard(op: Targeted, exists: boolean, rev: number, resolve: Resolve) {
  const expected = op.expected;

  if (expected !== undefined && "absent" in expected) return Option.some<Expected>(expected);

  if (expected !== undefined)
    return expected.rev >= 0
      ? Option.some<Expected>(expected)
      : Option.map(resolve(opId(op), expected.rev), (resolved): Expected => ({ rev: resolved }));

  return Option.some<Expected>(exists ? { rev } : { absent: true });
}

/**
 * Guards the first op on each item. A server rev the caller read is kept as it is; a rev the board
 * showed for this client's pending write becomes the rev the server gave that write. An op without
 * one is guarded with the acknowledged rev, and a new free item is put with `absent`; later ops on
 * the same item follow the first unguarded. None when an op targets an item missing from the
 * acknowledged canvas or names a write that never landed, so nothing of the transaction applies.
 */
export function guardOps(
  ops: readonly CanvasOp[],
  acknowledged: PlanningCanvas,
  resolve: Resolve,
): Option.Option<CanvasOp[]> {
  const revs = new Map(acknowledged.items.map((item) => [item.id, item.rev ?? 0]));
  const present = new Set(revs.keys());
  const seen = new Set<string>();
  const guarded: CanvasOp[] = [];

  for (const op of ops) {
    const id = opId(op);
    const [first, exists] = [!seen.has(id), present.has(id)];
    seen.add(id);

    if (op.op === "remove") present.delete(id);
    else present.add(id);

    if (op.op === "add") {
      guarded.push(
        first && op.item.kind !== "row"
          ? { op: "put", item: op.item, expected: { absent: true } }
          : op,
      );
      continue;
    }

    const creates = op.op === "put" && (op.expected === undefined || "absent" in op.expected);

    if (!exists && !creates) return Option.none();

    if (op.op === "show") {
      guarded.push(op);
      continue;
    }

    if (!first) {
      guarded.push(withExpected(op, undefined));
      continue;
    }

    const expected = firstGuard(op, exists, revs.get(id) ?? 0, resolve);

    if (Option.isNone(expected)) return Option.none();
    guarded.push(withExpected(op, expected.value));
  }

  return Option.some(guarded.map(served));
}

/** A queued write as the board drew it: its ops, the board before it was made, and after them. */
export interface Drawn {
  readonly tag: Option.Option<number>;
  readonly ops: readonly CanvasOp[];
  readonly before: PlanningCanvas;
  readonly after: PlanningCanvas;
}

/** The ops a write shows, built from the board drawn so far and the queued writes drawn before it. */
export type Project = (shown: PlanningCanvas, drawn: readonly Drawn[]) => readonly CanvasOp[];

export interface PendingWrite {
  readonly ops: readonly CanvasOp[];
  /** The rev the board shows on an item as this write drew it, until the server answers. */
  readonly rev: (item: CanvasItem) => number;
  /** Names the write for a later one that projects from it, such as the undo of it. */
  readonly tag: Option.Option<number>;
  readonly project: Option.Option<Project>;
  /** The board as drawn when the write was made: what undoing it while it waits brings back. */
  readonly before: Option.Option<PlanningCanvas>;
}

/**
 * The acknowledged canvas with the queued writes drawn on top, each whole or not at all. An item a
 * pending write changed carries that write's own rev, so a gesture built on it lands only on top of
 * that write.
 */
export function optimisticCanvas(
  base: PlanningCanvas,
  pending: readonly PendingWrite[],
  versions: Parameters<typeof applyCanvasOps>[2],
): PlanningCanvas {
  const drawn: Drawn[] = [];

  return pending.reduce((canvas, { ops: queued, rev, tag, project, before }) => {
    const ops = Option.match(project, { onNone: () => queued, onSome: (of) => of(canvas, drawn) });
    const applied = applyCanvasOps(canvas, ops.map(unguarded), versions);

    if (Result.isFailure(applied)) return canvas;
    const touched = firstOps(ops);

    const after = {
      ...applied.success,
      items: applied.success.items.map((item) =>
        touched.has(item.id) ? { ...item, rev: rev(item) } : item,
      ),
    };

    drawn.push({ tag, ops, before: Option.getOrElse(before, () => canvas), after });

    return after;
  }, base);
}
