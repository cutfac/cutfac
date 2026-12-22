import { Option, Schema } from "effect";

import { LiveComposition } from "../../../src/core/composition.ts";
import { q, request } from "../api/client.ts";
import { onItemEvent, onWorkspaceChange } from "../api/events.ts";
import type { EditorSession } from "./editor-session.ts";
import { failedAfter, LiveState, shownOf } from "./live.ts";
import { markAgent } from "./paint-timing.ts";
import { SerialReads } from "./serial-reads.ts";

const FilmResponse = Schema.NullOr(LiveComposition);

type Film = typeof FilmResponse.Type;

export class FilmStore {
  readonly #listeners = new Set<() => void>();
  #state: LiveState<Film>;
  #applied = 0;
  #owner: string | undefined;
  #dirty = false;
  #stop?: () => void;

  constructor(
    readonly id: string,
    readonly revision?: string,
    initial?: Film,
  ) {
    this.#state = initial === undefined ? LiveState.Loading() : LiveState.Loaded({ data: initial });
  }

  getSnapshot = () => this.#state;

  get data() {
    return Option.getOrUndefined(shownOf(this.#state));
  }

  get dirty() {
    return this.#dirty;
  }

  #show(state: LiveState<Film>) {
    this.#state = state;

    for (const listener of this.#listeners) listener();
  }

  ticket() {
    return this.#applied;
  }

  reset(owner: string) {
    this.#owner = owner;
    this.#applied++;
    this.#show(LiveState.Loading());

    if (this.#listeners.size) this.reload();
  }

  #apply(ticket: number, data: Film) {
    if (ticket !== this.#applied) return false;
    this.#applied++;
    this.#show(LiveState.Loaded({ data }));

    return true;
  }

  async accept(ticket: number, data: LiveComposition) {
    if (!this.#apply(ticket, data)) await this.refresh();

    return this.data;
  }

  readonly #reads = new SerialReads(
    async (signal) => {
      const ticket = this.ticket();
      const pinned = this.revision ? `&revision=${encodeURIComponent(this.revision)}` : "";

      try {
        const next = await request(FilmResponse, "/api/item/composition" + q(this.id) + pinned, {
          signal,
        });

        signal.throwIfAborted();

        if (ticket !== this.#applied) return false;

        if (!pinned && next && this.data !== undefined && this.data?.revision !== next.revision)
          markAgent(next.revision);

        return this.#apply(ticket, next);
      } catch (cause) {
        if (ticket !== this.#applied) return false;
        this.#show(
          failedAfter(cause instanceof Error ? cause.message : String(cause), this.#state),
        );
        throw cause;
      }
    },
    (dirty) => {
      this.#dirty = dirty;
    },
  );

  reload = this.#reads.invalidate;
  refresh = this.#reads.refresh;
  settled = () => (this.dirty ? this.refresh() : Promise.resolve());

  mirror(session: EditorSession) {
    const show = () => {
      if (session.item?.id !== this.id) return;

      if (this.data !== undefined && session.composition !== this.data)
        session.rememberComposition(this.data);
    };

    const ownerChanged = () => {
      if (session.item?.id !== this.id) return;
      const owner = session.item.doc.created ?? "";

      if (this.#owner !== undefined && this.#owner !== owner) this.reset(owner);
      else {
        this.#owner = owner;
        show();
      }
    };

    ownerChanged();
    const unwatch = session.subscribe(ownerChanged);
    const unsubscribe = this.subscribe(show);

    return () => {
      unwatch();
      unsubscribe();
    };
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);

    if (this.#listeners.size === 1) {
      if (this.revision === undefined) {
        const events = onItemEvent(this.id, (event) => {
          if (event.type === "composition") this.reload();
        });

        const changes = onWorkspaceChange((affects) => {
          if (affects(this.id)) this.reload();
        });

        this.#stop = () => {
          events();
          changes();
        };
      }

      this.reload();
    }

    return () => {
      this.#listeners.delete(listener);

      if (!this.#listeners.size) this.#stop?.();
    };
  };
}

const stores = new Map<string, WeakRef<FilmStore>>();

export function resetFilmStores() {
  stores.clear();
}

export function filmStore(id: string, initial?: Film) {
  const existing = stores.get(id)?.deref();

  if (existing) return existing;
  const store = new FilmStore(id, undefined, initial);
  stores.set(id, new WeakRef(store));

  return store;
}
