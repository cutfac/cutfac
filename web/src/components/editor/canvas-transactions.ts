import { Option, Schema } from "effect";

import type { CanvasItem, CanvasOp, PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import { canvasChangeEn } from "../../i18n/canvas-change-en.ts";
import {
  firstOps,
  guardOps,
  reGuard,
  sameContent,
  sameTouched,
  type PendingWrite,
  type Project,
} from "./canvas-guards.ts";

/** What a transaction sent, the canvas its guards were taken from, and the server's answer. */
export interface CanvasAck {
  readonly sent: readonly CanvasOp[];
  readonly before: PlanningCanvas;
  readonly after: PlanningCanvas;
}

export interface CanvasTransaction {
  /** Shown on the board until the server answers. */
  readonly ops: readonly CanvasOp[];
  /**
   * Shown instead of `ops`, built from the board as drawn. A gesture built on what it shows lands
   * only if this transaction landed the content that gesture saw.
   */
  readonly project?: Project;
  /** Names the transaction for a later one's projection. */
  readonly tag?: number;
  /** The board as drawn when the transaction was made. */
  readonly before?: PlanningCanvas;
  /** Builds the ops from the acknowledged canvas right before sending; none sends nothing. */
  readonly prepare?: (acknowledged: PlanningCanvas) => readonly CanvasOp[];
  readonly acknowledged?: (ack: CanvasAck) => void;
}

interface Queued extends CanvasTransaction {
  readonly seq: number;
  readonly revs: ShownRevs;
  readonly finish: (ok: boolean) => void;
}

interface Waiter {
  readonly until: number;
  readonly resolve: (ok: boolean) => void;
  refused: boolean;
}

export interface CanvasTransactionDeps {
  /** Sends one transaction; `signal` aborts once the client stops waiting for the answer. */
  readonly send: (
    ops: readonly [CanvasOp, ...CanvasOp[]],
    signal: AbortSignal,
    before: PlanningCanvas,
  ) => Promise<CanvasAck | undefined>;
  readonly acknowledged: () => PlanningCanvas;
  readonly settled?: () => Promise<void>;
  /** Reports a refused transaction and reloads, rejecting if the reload fails. */
  readonly refused: (error: Error) => Promise<void>;
  /**
   * The reload after a refusal failed or hadn't finished when the timeout passed, so the board may
   * be behind the server. The returned function runs if that reload succeeds after all.
   */
  readonly reloadFailed: () => () => void;
}

/** Calls `fire` once `ms` have passed, unless the returned function cancels it first. */
export type CanvasTimer = (ms: number, fire: () => void) => () => void;

/** How long a write or the reload after a refusal may take before the queue moves on. */
export const CANVAS_WRITE_TIMEOUT_MS = 15_000;

/** The server didn't answer a canvas write in time, so the client gave it up. */
export class CanvasWriteTimedOut extends Schema.TaggedError<CanvasWriteTimedOut>()(
  "CanvasWriteTimedOut",
  { message: Schema.String },
) {}

const realTimer: CanvasTimer = (ms, fire) => {
  const id = setTimeout(fire, ms);

  return () => clearTimeout(id);
};

/** What `run` settles to, or none once the timeout passes first, when its signal aborts. */
function bounded<A>(timer: CanvasTimer, run: (signal: AbortSignal) => Promise<A>) {
  const controller = new AbortController();

  return new Promise<Option.Option<A>>((resolve, reject) => {
    const cancel = timer(CANVAS_WRITE_TIMEOUT_MS, () => {
      controller.abort();
      resolve(Option.none());
    });

    // A `run` that throws before returning a promise fails the same way as one that rejects.
    const running = new Promise<A>((start) => start(run(controller.signal)));

    running.finally(cancel).then((value) => resolve(Option.some(value)), reject);
    running.catch(() => controller.abort());
  });
}

export class CanvasItemChanged extends Error {
  override message = canvasChangeEn.changedOnBoard;
}

interface ShownItem {
  readonly item: CanvasItem;
  readonly rev: number;
}

/**
 * The revs a queued write shows until the server answers. A write with fixed ops shows one. A
 * projected write shows another for each content it draws an item with, so a gesture names the
 * very content it was built on, and lands only if the write landed that content.
 */
function shownRevs(projected: boolean, fresh: () => number) {
  const first = -fresh();
  const drawn = new Map<string, readonly ShownItem[]>();

  const find = (item: CanvasItem) =>
    Option.fromUndefinedOr(drawn.get(item.id)?.find((entry) => sameContent(entry.item, item))?.rev);

  function of(item: CanvasItem) {
    if (!projected) return first;
    const known = find(item);

    if (Option.isSome(known)) return known.value;
    const seen = drawn.get(item.id) ?? [];
    const rev = seen.length === 0 ? first : -fresh();
    drawn.set(item.id, [...seen, { item, rev }]);

    return rev;
  }

  return {
    of,
    /** The rev shown for a landed item, if the board ever drew it like that. */
    landed: (touched: ReadonlyMap<string, CanvasOp>) => (item: CanvasItem) =>
      projected ? find(item) : touched.has(item.id) ? Option.some(first) : Option.none<number>(),
  };
}

type ShownRevs = ReturnType<typeof shownRevs>;

/** For each item, the rev the board showed for this client's latest landed write and the rev it got. */
function landedRevs() {
  const landed = new Map<string, { readonly shown: number; readonly item: CanvasItem }>();

  return {
    resolve: (canvas: PlanningCanvas) => (id: string, rev: number) => {
      const entry = landed.get(id);
      const current = canvas.items.find((item) => item.id === id);

      return entry?.shown === rev && current && sameContent(entry.item, current)
        ? Option.some(current.rev ?? 0)
        : Option.none<number>();
    },
    record: (shown: (item: CanvasItem) => Option.Option<number>, { sent, after }: CanvasAck) => {
      for (const id of firstOps(sent).keys()) {
        const now = after.items.find((item) => item.id === id);
        const rev = now === undefined ? Option.none<number>() : shown(now);

        if (now === undefined || Option.isNone(rev)) landed.delete(id);
        else landed.set(id, { shown: rev.value, item: now });
      }
    },
    forget: (ops: readonly CanvasOp[]) => {
      for (const id of firstOps(ops).keys()) landed.delete(id);
    },
  };
}

/**
 * Each transaction is one request, sent in the order it was made, and applies whole or not at all.
 * While queued, the items it changes show rev `-seq`. `bind` gives it the current dependencies;
 * it reads them only while sending. A request or a reload that outlasts the timeout is given up,
 * so one the server never answers can't hold up the rest.
 */
export function canvasTransactions(initial: CanvasTransactionDeps, timer = realTimer) {
  let deps = initial;
  let queue: readonly Queued[] = [];
  let shown: readonly PendingWrite[] = [];
  let draining: Promise<void> | undefined;
  let submitted = 0;
  let temps = 0;
  const landed = landedRevs();
  const waiters = new Set<Waiter>();
  const listeners = new Set<() => void>();

  const temp = () => {
    temps += 1;

    return temps;
  };

  function publish() {
    shown = queue.map(({ ops, revs, tag, project, before }) => ({
      ops,
      rev: revs.of,
      tag: Option.fromUndefinedOr(tag),
      project: Option.fromUndefinedOr(project),
      before: Option.fromUndefinedOr(before),
    }));

    for (const listener of listeners) listener();
  }

  async function refuse(ops: readonly CanvasOp[], error: Error) {
    landed.forget(ops);
    const reload = deps.refused(error);

    const report = await bounded(timer, () => reload).then(Option.isNone, () => true);

    if (!report) return false;
    const caughtUp = deps.reloadFailed();

    reload.then(caughtUp, () => {});

    return false;
  }

  async function sendOne({ ops, prepare, acknowledged, revs, before: drawn }: Queued) {
    if (prepare && deps.settled) {
      try {
        await deps.settled();
      } catch (error) {
        return refuse(ops, error instanceof Error ? error : new Error(String(error)));
      }
    }

    const before = deps.acknowledged();
    const built = prepare?.(before) ?? ops;

    if (built.length === 0) return true;
    const guarded = guardOps(built, before, landed.resolve(before));
    const touched = [...ops, ...built];

    if (Option.isNone(guarded) || (!prepare && drawn && !sameTouched(built, drawn, before)))
      return refuse(touched, new CanvasItemChanged());
    const [first, ...rest] = guarded.value;

    if (first === undefined) return true;
    const sent: [CanvasOp, ...CanvasOp[]] = [first, ...rest];
    let answer: Option.Option<CanvasAck | undefined>;

    try {
      const validated = !prepare && drawn ? reGuard(sent, drawn, before) : sent;
      answer = await bounded(timer, (signal) => deps.send(validated, signal, before));
    } catch (error) {
      return refuse(touched, error instanceof Error ? error : new Error(String(error)));
    }

    if (Option.isNone(answer))
      return refuse(touched, new CanvasWriteTimedOut({ message: "The canvas write timed out." }));

    const ack = answer.value;

    if (!ack) {
      landed.forget(touched);

      return true;
    }

    landed.record(revs.landed(firstOps(ops)), ack);
    acknowledged?.(ack);

    return true;
  }

  function settle(seq: number, ok: boolean) {
    for (const waiter of waiters) {
      if (!ok) waiter.refused = true;

      if (waiter.until > seq) continue;
      waiters.delete(waiter);
      waiter.resolve(!waiter.refused);
    }
  }

  async function drain() {
    try {
      for (let next = queue[0]; next !== undefined; next = queue[0]) {
        const ok = await sendOne(next).catch(() => false);
        queue = queue.slice(1);
        publish();
        settle(next.seq, ok);
        next.finish(ok);
      }
    } finally {
      draining = undefined;

      if (queue.length > 0) draining = drain();
    }
  }

  /** An empty transaction is a no-op that resolves true. */
  function commit(transaction: CanvasTransaction): Promise<boolean> {
    if (transaction.ops.length === 0 && transaction.prepare === undefined)
      return Promise.resolve(true);

    return new Promise<boolean>((finish) => {
      submitted += 1;
      const revs = shownRevs(transaction.project !== undefined, temp);
      queue = [...queue, { ...transaction, seq: submitted, revs, finish }];
      publish();
      draining ??= drain();
    });
  }

  async function wait() {
    for (let current = draining; current !== undefined; current = draining) await current;
  }

  /** Waits for every transaction queued so far; true when none of them was refused. */
  function settled() {
    if (queue.length === 0) return Promise.resolve(true);

    return new Promise<boolean>((resolve) => {
      waiters.add({ until: submitted, resolve, refused: false });
    });
  }

  return {
    commit,
    wait,
    settled,
    pending: () => shown,
    idle: () => queue.length === 0,
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    bind: (next: CanvasTransactionDeps) => {
      deps = next;
    },
  };
}

export type CanvasTransactions = ReturnType<typeof canvasTransactions>;

/**
 * One coordinator per item, shared by every page shown for it, so settling covers them all. An
 * item's coordinator is kept while it still has writes to send; idle ones go when another opens.
 */
export function itemTransactions() {
  const open = new Map<string, CanvasTransactions>();

  return (key: string, deps: CanvasTransactionDeps) => {
    const kept = open.get(key);

    if (kept !== undefined) return kept;

    for (const [other, transactions] of open) if (transactions.idle()) open.delete(other);
    const created = canvasTransactions(deps);
    open.set(key, created);

    return created;
  };
}
