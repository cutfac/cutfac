import { Schema } from "effect";

import { DraftValue, type Planning } from "../../../src/core/planning.ts";
import type { ItemDetail } from "../api.ts";
import type { EditorSession } from "./editor-session.ts";
import { itemStore, StaleWrite } from "./item-store.ts";
import { changePlanning } from "./planning-lane.ts";

type Status = "idle" | "saving" | "saved" | { error: unknown };

const same = Schema.toEquivalence(DraftValue);

function omit<T>(map: ReadonlyMap<string, T>, key: string) {
  if (!map.has(key)) return map;
  const next = new Map(map);
  next.delete(key);

  return next;
}

const writers = new Map<string, ReturnType<typeof createWriter>>();

export function draftWriter(session: EditorSession, item: ItemDetail, base: string) {
  const key = JSON.stringify([item.id, item.doc.created, base]);
  const existing = writers.get(key);

  if (existing?.current()) return existing;

  for (const [id, writer] of writers) if (writer.idle()) writers.delete(id);
  const writer = createWriter(key, session, item, base);
  writers.set(key, writer);

  return writer;
}

function createWriter(key: string, session: EditorSession, item: ItemDetail, base: string) {
  const store = itemStore(item.id, item);
  const owner = store.ticket();
  let generation = 0;
  let pending: { value: DraftValue; generation: number } | undefined;
  let inFlight: Promise<string | null | undefined> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let state: Status = "idle";
  const listeners = new Set<() => void>();

  const remote = (book = store.data?.planning) => book?.drafts.find((d) => d.base === base);
  const tokens = () => session.get("draftTokens");
  const current = (): boolean => store.current(owner) && writers.get(key)?.queue === queue;

  function status(value: Status) {
    state = value;

    for (const listener of listeners) listener();
  }

  function expected() {
    return tokens().has(base) ? tokens().get(base)! : (remote()?.token ?? null);
  }

  function clear(sent: number) {
    if (sent !== generation || !current()) return;
    clearTimeout(timer);
    timer = undefined;
    pending = undefined;
    session.set("storyDrafts", (m) => omit(m, base));
    session.set("outlineDrafts", (m) => omit(m, base));
    session.set("draftTokens", (m) => omit(m, base));
  }

  function matches(answer: Planning, reconciled: Planning) {
    return remote(answer)?.token === remote(reconciled)?.token;
  }

  async function drain() {
    let savedToken: string | null | undefined;

    while (pending && current()) {
      const sent = pending;
      const old = remote();
      const unchanged = old && same(old.value, sent.value);

      const book = unchanged
        ? store.data?.planning
        : await changePlanning(
            item,
            {
              kind: "draft",
              base,
              expected: expected(),
              value: sent.value,
            },
            { matches },
          );

      if (!current()) return;

      if (!book) throw new StaleWrite();

      if (!unchanged) savedToken = remote(book)?.token ?? null;

      if (generation === sent.generation) clear(sent.generation);
      else if (pending)
        session.set("draftTokens", (m) => new Map(m).set(base, remote(book)?.token ?? null));
    }

    status("saved");

    return savedToken;
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;

    if (inFlight) return inFlight;

    if (!pending) return Promise.resolve(undefined);
    status("saving");
    inFlight = drain()
      .catch((error) => {
        status({ error });
        throw error;
      })
      .finally(() => {
        inFlight = undefined;
      });

    return inFlight;
  }

  function queue(value: DraftValue, seen = remote()?.token ?? null) {
    if (!current()) return;

    if (!tokens().has(base)) session.set("draftTokens", (map) => new Map(map).set(base, seen));

    if (value.kind === "board")
      session.set("storyDrafts", (map) => new Map(map).set(base, value.plan));

    if (value.kind === "outline")
      session.set("outlineDrafts", (map) => new Map(map).set(base, value.outline));
    pending = { value, generation: ++generation };
    status("saving");
    clearTimeout(timer);
    timer = setTimeout(() => void flush().catch(() => {}), 350);
  }

  function resume(active: EditorSession) {
    session = active;

    if (pending) return;
    const plan = session.get("storyDrafts").get(base);
    const outline = session.get("outlineDrafts").get(base);

    const selected = session.get("storyPick")?.selected;

    if (selected && tokens().has(base) && !plan && !outline) queue({ kind: "ideas", selected });

    if (!plan && !outline) return;

    if (!tokens().has(base) && remote())
      session.set("draftTokens", (map) => new Map(map).set(base, null));

    if (plan) queue({ kind: "board", plan });
    else if (outline) queue({ kind: "outline", outline });
  }

  async function refresh() {
    const started = generation;
    await store.refresh();

    if (!current() || generation !== started) return;
    clear(started);
    status("idle");
  }

  return {
    queue,
    current,
    flush,
    resume,
    refresh,
    clear,
    generation: () => generation,
    idle: () => listeners.size === 0 && !inFlight && !timer,
    read: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn);

      return () => {
        listeners.delete(fn);
      };
    },
  };
}
