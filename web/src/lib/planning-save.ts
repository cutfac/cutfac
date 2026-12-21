import { Schema } from "effect";

import { DraftValue, type Planning, type PlanDraft } from "../../../src/core/planning.ts";
import { api, type ItemDetail } from "../api.ts";
import { newestPlanning } from "./creative.ts";
import type { EditorSession } from "./editor-session.ts";
import { itemStore, type Ticket } from "./item-store.ts";
import { changePlanning } from "./legacy-planning.ts";

type Status = "idle" | "saving" | "saved" | { error: unknown };

const same = Schema.toEquivalence(DraftValue);

function omit<T>(map: ReadonlyMap<string, T>, key: string) {
  if (!map.has(key)) return map;
  const next = new Map(map);
  next.delete(key);

  return next;
}

export function draftWriter(
  session: EditorSession,
  item: ItemDetail,
  base: string,
  notify: (item: ItemDetail, ticket?: Ticket) => void,
) {
  let pending: DraftValue | undefined;
  let inFlight: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let state: Status = "idle";
  const listeners = new Set<() => void>();

  const current = () =>
    session.item?.id === item.id && session.item.doc.created === item.doc.created
      ? session.item
      : item;

  const remote = () => current().planning?.drafts.find((d) => d.base === base);
  const tokens = () => session.get("draftTokens");

  function status(value: Status) {
    state = value;

    for (const listener of listeners) listener();
  }

  function expected() {
    return tokens().has(base) ? tokens().get(base)! : (remote()?.token ?? null);
  }

  function clear(sent?: DraftValue) {
    clearTimeout(timer);
    pending = undefined;

    if (sent?.kind === "board" && session.get("storyDrafts").get(base) !== sent.plan) return;

    if (sent?.kind === "outline" && session.get("outlineDrafts").get(base) !== sent.outline) return;
    const pick = session.get("storyPick");

    if (sent?.kind === "ideas" && pick?.version === base && pick.selected !== sent.selected) return;
    session.set("storyDrafts", (m) => omit(m, base));
    session.set("outlineDrafts", (m) => omit(m, base));
    session.set("draftTokens", (m) => omit(m, base));
  }

  function update(book: Planning) {
    const latest = current();

    if (session.item && session.item.doc.created !== item.doc.created) return;

    if (newestPlanning(latest.planning, book) === book) notify({ ...latest, planning: book });
  }

  async function drain() {
    while (pending) {
      const sent = pending;
      const old = remote();

      const book =
        old && same(old.value, sent)
          ? current().planning!
          : await changePlanning(item, {
              kind: "draft",
              base,
              expected: expected(),
              value: sent,
            });

      const saved = book.drafts.find((d) => d.base === base);
      update(book);

      if (sent === pending) {
        clear(sent);
      } else session.set("draftTokens", (m) => new Map(m).set(base, saved?.token ?? null));
    }

    status("saved");
  }

  function flush() {
    clearTimeout(timer);

    if (inFlight) return inFlight;

    if (!pending) return Promise.resolve();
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

  function queue(value: DraftValue) {
    if (!tokens().has(base))
      session.set("draftTokens", (map) => new Map(map).set(base, remote()?.token ?? null));

    if (value.kind === "board")
      session.set("storyDrafts", (map) => new Map(map).set(base, value.plan));

    if (value.kind === "outline")
      session.set("outlineDrafts", (map) => new Map(map).set(base, value.outline));
    pending = value;
    status("saving");
    clearTimeout(timer);
    timer = setTimeout(() => void flush().catch(() => {}), 350);
  }

  function resume(saved: PlanDraft | undefined) {
    const plan = session.get("storyDrafts").get(base);
    const outline = session.get("outlineDrafts").get(base);

    const selected = session.get("storyPick")?.selected;

    if (selected && tokens().has(base) && !plan && !outline) queue({ kind: "ideas", selected });

    if (!plan && !outline) return;

    if (!tokens().has(base) && saved)
      session.set("draftTokens", (map) => new Map(map).set(base, null));

    if (plan) queue({ kind: "board", plan });
    else if (outline) queue({ kind: "outline", outline });
  }

  async function refresh() {
    const ticket = itemStore(item.id, item).ticket();
    const latest = await api.item(item.id);
    clear();
    notify(latest, ticket);
    status("idle");
  }

  return {
    queue,
    flush,
    resume,
    refresh,
    clear,
    update,
    read: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn);

      return () => {
        listeners.delete(fn);
      };
    },
  };
}
