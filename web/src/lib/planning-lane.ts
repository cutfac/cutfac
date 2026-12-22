import { Schema } from "effect";

import type { IfMatch } from "../../../src/core/itemRevision.ts";
import {
  PlanVersion,
  priorPlanning,
  type Planning,
  type PlanningChange,
} from "../../../src/core/planning.ts";
import { api, type ItemDetail, type PlanningResult } from "../api.ts";
import { StaleRevisionError } from "../api/client.ts";
import { itemStore, StaleWrite, StoreUncertain } from "./item-store.ts";

const lanes = new Map<string, Promise<void>>();

/** Only physical writes belong here. Flush the draft and canvas queue before joining the lane. */
export function inPlanningLane<A>(id: string, run: () => Promise<A>): Promise<A> {
  const previous = lanes.get(id) ?? Promise.resolve();
  const result = previous.then(run);

  const release = () => {
    if (lanes.get(id) === tail) lanes.delete(id);
  };

  const tail = result.then(release, release);
  lanes.set(id, tail);

  return result;
}

export function bookOf(item: ItemDetail) {
  if (item.planningError) throw new StoreUncertain();

  return item.planning ?? priorPlanning(item.doc.created ?? "", item.doc.feedback);
}

export function planningBook(item: ItemDetail) {
  const current = itemStore(item.id, item).data;

  if (!current || current.doc.created !== item.doc.created) throw new StoreUncertain();

  return bookOf(current);
}

interface WriteOptions {
  readonly signal?: AbortSignal;
  readonly canSend?: () => boolean;
  readonly matches?: (answer: Planning, current: Planning) => boolean;
}

/** Release the lane at the canvas deadline even if the transport doesn't finish aborting. */
function untilAbort(request: Promise<PlanningResult>, signal?: AbortSignal) {
  if (!signal) return request;
  const stopped = Promise.withResolvers<never>();
  const abort = () => stopped.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });

  return Promise.race([request, stopped.promise]).finally(() =>
    signal.removeEventListener("abort", abort),
  );
}

export function writePlanning(
  item: ItemDetail,
  send: (book: Planning, ifMatch: IfMatch) => Promise<PlanningResult>,
  { signal, matches, canSend }: WriteOptions = {},
) {
  const store = itemStore(item.id, item);
  const owner = store.ticket();

  return inPlanningLane(item.id, async () => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      signal?.throwIfAborted();

      if (!store.current(owner)) return;

      if (!store.data) await store.refresh();

      if (!store.current(owner) || store.data?.doc.created !== item.doc.created) return;

      if (canSend && !canSend()) return;
      signal?.throwIfAborted();

      const { item: current, ticket, ifMatch } = store.snapshot(["planning"]);
      let answer: PlanningResult;

      try {
        answer = await untilAbort(send(bookOf(current), ifMatch), signal);
      } catch (error) {
        signal?.throwIfAborted();

        if (!store.current(ticket)) return;

        if (!(error instanceof StaleRevisionError)) throw error;
        await store.refresh();

        if (error.part === "owner" || !store.current(ticket)) return;

        if (error.part !== "planning") throw error;
        continue;
      }

      signal?.throwIfAborted();

      if (!store.current(ticket)) return;

      if (!store.data) await store.refresh();

      if (!store.current(ticket)) return;
      signal?.throwIfAborted();

      if (!(await store.acceptPlanning(ticket, answer))) return;
      await store.settled();

      if (!store.current(ticket)) return;
      const book = planningBook(item);

      if (matches && !matches(answer.planning, book)) return;

      return book;
    }

    throw new StaleWrite();
  });
}

const sameVersion = Schema.toEquivalence(PlanVersion);

export function changePlanning(
  item: ItemDetail,
  change: Extract<PlanningChange, { base: string }>,
  options?: WriteOptions,
) {
  const version = (book: Planning) => book.versions.find((entry) => entry.id === change.base);
  const token = (book: Planning) => book.drafts.find((entry) => entry.base === change.base)?.token;
  const seen = itemStore(item.id, item).data ?? item;
  const original = bookOf(seen);
  const source = version(original);

  return writePlanning(
    item,
    (book, ifMatch) => {
      if (change.kind === "fork" || change.kind === "select") {
        const current = version(book);

        if (!source || !current || !sameVersion(source, current)) throw new StaleWrite();

        if (change.kind === "select" && token(original) !== token(book)) throw new StaleWrite();
      }

      return api.changePlanning(item.id, change, options?.signal, ifMatch);
    },
    options,
  );
}
