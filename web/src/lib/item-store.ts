import { Option, Schema } from "effect";
import { useLayoutEffect, useSyncExternalStore } from "react";

import { itemNotFoundMessage, ItemPart } from "../../../src/core/errors.ts";
import type { IfMatch } from "../../../src/core/itemRevision.ts";
import {
  api,
  ItemDetail,
  onWorkspaceChange,
  type ItemSummary,
  type PlanningResult,
} from "../api.ts";
import { StaleRevisionError } from "../api/client.ts";
import type { EditorSession } from "./editor-session.ts";
import { filmStore } from "./film-store.ts";
import { failedAfter, LiveState, shownOf } from "./live.ts";
import { SerialReads, StoreUncertain } from "./serial-reads.ts";

export { StoreUncertain };

export class StaleWrite extends Schema.TaggedError<StaleWrite>()("StaleWrite", {
  part: Schema.optional(ItemPart),
}) {}

const fields = {
  item: ["doc"],
  planning: ["planning", "planningError"],
  history: ["history"],
  kept: ["kept", "keptError"],
  files: [
    "media",
    "references",
    "docs",
    "sequence",
    "hasComposition",
    "draftFrame",
    "updatedAt",
    "dir",
  ],
  run: ["running", "active"],
} as const satisfies Record<string, readonly (keyof ItemDetail)[]>;

export type Group = keyof typeof fields;

type Part = keyof ItemDetail["revisions"];

const groups: readonly Group[] = ["item", "planning", "history", "kept", "files", "run"];

const parts: readonly Part[] = ["item", "planning", "history", "kept"];

export interface Ticket {
  readonly generation: number;
  readonly counts: Readonly<Record<Group, number>>;
}

interface State {
  readonly state: LiveState<ItemDetail>;
  readonly data: ItemDetail | undefined;
  readonly dirty: boolean;
}

export function ifMatchOf(item: ItemDetail, wanted: readonly Part[]): IfMatch {
  const tokens: Partial<Record<Part, string>> = {};

  for (const part of wanted) tokens[part] = item.revisions[part];

  return { owner: item.doc.created ?? "", ...tokens };
}

export class ItemStore {
  readonly #listeners = new Set<() => void>();
  readonly #counts = { item: 0, planning: 0, history: 0, kept: 0, files: 0, run: 0 };
  #generation = 0;
  #missing = false;
  #state: State;
  #stop?: () => void;
  #summary: IfMatch | undefined;

  constructor(
    readonly id: string,
    initial?: ItemDetail | ItemSummary,
  ) {
    const data = initial && "doc" in initial ? initial : undefined;

    if (initial && "revision" in initial)
      this.#summary = { owner: initial.created ?? "", item: initial.revision };
    this.#state = {
      data,
      state: data ? LiveState.Loaded({ data }) : LiveState.Loading(),
      dirty: false,
    };
  }

  get data() {
    return this.#state.data;
  }
  get dirty() {
    return this.#state.dirty;
  }
  get active() {
    return this.#listeners.size > 0;
  }
  get missing() {
    return this.#missing;
  }
  get #owner() {
    return this.data ? (this.data.doc.created ?? "") : this.#summary?.owner;
  }
  getSnapshot = () => this.#state;

  seed(item: ItemDetail) {
    if (this.#missing || !this.data || this.data.doc.created !== item.doc.created)
      this.#generation++;
    filmStore(this.id).reset(item.doc.created ?? "");
    this.#install(item, false);
  }

  expire() {
    if (this.active) return;

    this.#missing = false;

    if (this.data) this.#summary = ifMatchOf(this.data, parts);
    this.#state = { state: LiveState.Loading(), data: undefined, dirty: true };
  }

  #publish(state: State) {
    this.#state = state;

    for (const listener of this.#listeners) listener();
  }

  #show(state: LiveState<ItemDetail>) {
    this.#publish({ state, data: Option.getOrUndefined(shownOf(state)), dirty: this.dirty });
  }

  #install(data: ItemDetail, dirty: boolean) {
    this.#missing = false;
    this.#summary = undefined;

    for (const group of groups) this.#counts[group]++;
    this.#publish({ state: LiveState.Loaded({ data }), data, dirty });
  }

  readonly #reads = new SerialReads(
    async (signal) => {
      const ticket = this.ticket();

      try {
        const next = await api.item(this.id, signal);
        signal.throwIfAborted();

        if (ticket.generation !== this.#generation) return true;
        const replaced = this.#owner !== undefined && this.#owner !== (next.doc.created ?? "");

        if (!this.data || replaced) {
          if (this.#missing || replaced) this.#generation++;
          this.#install(next, this.dirty);

          return true;
        }

        return this.#apply(ticket, next, groups);
      } catch (cause) {
        if (ticket.generation !== this.#generation) return true;
        const error = cause instanceof Error ? cause.message : String(cause);

        if (error === itemNotFoundMessage(this.id)) {
          this.#generation++;
          this.#missing = true;
          this.#summary = undefined;
          this.#show(LiveState.Failed({ error, last: Option.none() }));

          return true;
        }

        this.#show(failedAfter(error, this.#state.state));
        throw cause;
      }
    },
    (dirty) => {
      if (dirty !== this.dirty) this.#publish({ ...this.#state, dirty });
    },
  );

  reload = this.#reads.invalidate;
  refresh = this.#reads.refresh;
  settled = () => (this.dirty ? this.refresh() : Promise.resolve());

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);

    if (this.#listeners.size === 1) {
      this.#stop = onWorkspaceChange((affects) => {
        if (affects(this.id)) this.reload();
      });
      this.reload();
    }

    return () => {
      this.#listeners.delete(listener);

      if (!this.active) this.#stop?.();
    };
  };

  ticket(): Ticket {
    return { generation: this.#generation, counts: { ...this.#counts } };
  }

  current(ticket: Ticket) {
    return ticket.generation === this.#generation && !this.#missing;
  }

  ifMatch(wanted: readonly Part[]): IfMatch {
    if (this.data) return ifMatchOf(this.data, wanted);

    if (this.#summary) return this.#summary;
    throw new StoreUncertain();
  }

  snapshot(wanted: readonly Part[]) {
    if (!this.data) throw new StoreUncertain();

    return { item: this.data, ifMatch: this.ifMatch(wanted), ticket: this.ticket() };
  }

  #apply(ticket: Ticket, delta: Partial<ItemDetail>, owns: readonly Group[]) {
    if (!this.data) {
      if (
        this.active ||
        this.dirty ||
        !this.#summary ||
        !delta.doc ||
        !delta.revisions ||
        owns.some((group) => ticket.counts[group] !== this.#counts[group])
      )
        return false;

      for (const group of owns) {
        this.#counts[group]++;

        if (group !== "files" && group !== "run")
          this.#summary = { ...this.#summary, [group]: delta.revisions[group] };
      }

      return true;
    }

    const revisions = { ...this.data.revisions };
    const next = { ...this.data, revisions };
    let skipped = false;

    for (const group of owns) {
      if (ticket.counts[group] !== this.#counts[group]) {
        skipped = true;
        continue;
      }

      this.#counts[group]++;

      for (const key of fields[group]) {
        if (key in delta) Object.assign(next, { [key]: delta[key] });
        else Reflect.deleteProperty(next, key);
      }

      if (group !== "files" && group !== "run" && delta.revisions)
        revisions[group] = delta.revisions[group];
    }

    this.#show(LiveState.Loaded({ data: next }));

    return !skipped;
  }

  async accept(ticket: Ticket, delta: Partial<ItemDetail>, owns: readonly Group[]) {
    if (!this.current(ticket)) return false;

    if (delta.doc && this.#owner !== undefined && (delta.doc.created ?? "") !== this.#owner) {
      this.reload();

      return false;
    }

    if (!this.#apply(ticket, delta, owns)) await this.refresh();

    return this.current(ticket);
  }

  acceptPlanning(ticket: Ticket, { planning, revision }: PlanningResult) {
    const { item } = this.snapshot([]);

    return this.accept(ticket, { planning, revisions: { ...item.revisions, planning: revision } }, [
      "planning",
    ]);
  }
}

const stores = new Map<string, ItemStore>();

export function resetItemStores() {
  stores.clear();
}

export function itemStore(id: string, initial?: ItemDetail | ItemSummary) {
  let store = stores.get(id);

  if (!store) {
    store = new ItemStore(id, initial);
    stores.set(id, store);
  }

  return store;
}

export function inactiveItems(affects: (id: string) => boolean) {
  for (const [id, store] of stores) if (affects(id)) store.expire();

  return (id: string) => affects(id) && !stores.get(id)?.active;
}

export function useItemStore(id: string, session: EditorSession) {
  const store = itemStore(id, session.item?.id === id ? session.item : undefined);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useLayoutEffect(() => {
    const mirror = () => {
      if (store.data && session.item !== store.data) session.rememberItem(store.data);

      if (store.missing) session.clearView();
    };

    mirror();

    return store.subscribe(mirror);
  }, [store, session]);

  return { ...snapshot, reload: store.reload };
}

export type StalePolicy = (
  fresh: ItemDetail,
  error: StaleRevisionError,
) => "retry" | "drop" | "notify";

interface Write<A> {
  readonly owns: readonly Group[];
  readonly send: (ifMatch: IfMatch) => Promise<A>;
  readonly accept?: (result: A) => Partial<ItemDetail> | undefined;
  readonly onStale?: StalePolicy;
}

const isDetail = Schema.is(ItemDetail);

export async function writeItem<A>(
  id: string,
  { owns, send, accept, onStale }: Write<A>,
): Promise<A | undefined> {
  const store = itemStore(id);

  for (let attempt = 1; attempt <= 3; attempt++) {
    if (store.missing) return undefined;
    const ticket = store.ticket();

    try {
      const result = await send(store.ifMatch(parts));

      if (!store.current(ticket)) return undefined;
      const delta = accept ? accept(result) : isDetail(result) ? result : undefined;

      if (delta && !(await store.accept(ticket, delta, owns))) return undefined;

      return store.current(ticket) ? result : undefined;
    } catch (cause) {
      if (!(cause instanceof StaleRevisionError)) throw cause;

      if (!store.current(ticket)) return undefined;
      await store.refresh();

      if (!store.current(ticket) || cause.part === "owner" || !store.data) return undefined;
      const policy = onStale?.(store.data, cause) ?? "notify";

      if (policy === "drop") return undefined;

      if (policy === "notify") throw new StaleWrite({ part: cause.part });
    }
  }

  throw new StaleWrite();
}
