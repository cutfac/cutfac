import { api, type ItemDetail, type ItemPatch, type ItemSource, type ItemSummary } from "../api.ts";
import { ifMatchOf, itemStore, StaleWrite, writeItem } from "./item-store.ts";
import { sourceKey } from "./sources.ts";

type Details = Pick<ItemPatch, "title" | "hook" | "notes" | "status">;

type Original = ItemDetail | ItemSummary;

const fields = ["title", "hook", "notes", "status"] as const;

function outcome(original: Original, patch: Details, fresh: ItemDetail) {
  const before = "doc" in original ? original.doc : { ...original, notes: undefined };
  let done = true;

  for (const key of fields) {
    const next = patch[key];
    const current = fresh.doc[key] ?? "";

    if (next === undefined || next === current) continue;

    if (current !== (before[key] ?? "")) return "notify";
    done = false;
  }

  return done ? "done" : "retry";
}

/** `original` is what was on screen when editing began, not when the field lost focus. */
export async function saveDetails(original: Original, patch: Details, automatic = false) {
  const { id } = original;
  const store = itemStore(id, original);

  const base =
    "doc" in original
      ? ifMatchOf(original, ["item"])
      : { owner: original.created ?? "", item: original.revision };

  let match = base;
  let done = false;

  if (store.data && store.active) {
    if ((store.data.doc.created ?? "") !== base.owner) return undefined;
    const action = outcome(original, patch, store.data);

    if (action === "done") return store.data;

    if (action === "notify") {
      if (automatic) return undefined;
      throw new StaleWrite();
    }

    if ("doc" in original) match = store.ifMatch(["item"]);
  }

  const result = await writeItem(id, {
    owns: ["item", "history"],
    send: () => api.updateItem(id, patch, match),
    onStale: (fresh) => {
      if ((fresh.doc.created ?? "") !== base.owner) return "drop";
      const action = outcome(original, patch, fresh);
      done = action === "done";
      match = ifMatchOf(fresh, ["item"]);

      return done || (automatic && action === "notify")
        ? "drop"
        : action === "retry"
          ? "retry"
          : "notify";
    },
  });

  return done ? store.data : result;
}

export function changeSource(item: ItemDetail, source: ItemSource, action: "add" | "remove") {
  const store = itemStore(item.id, item);
  const key = sourceKey(source);
  const present = (other: ItemSource) => sourceKey(other) === key;
  const needed = (fresh: ItemDetail) => fresh.doc.sources.some(present) !== (action === "add");

  if (store.data?.doc.created !== item.doc.created || !store.data || !needed(store.data))
    return Promise.resolve();

  return writeItem(item.id, {
    owns: ["item", "history"],
    send: () => {
      const { item: fresh, ifMatch } = store.snapshot(["item"]);
      const list = fresh.doc.sources;

      const sources =
        action === "add" ? [...list, source] : list.filter((other) => !present(other));

      return api.updateItem(item.id, { sources }, ifMatch);
    },
    onStale: (fresh) => (needed(fresh) ? "retry" : "drop"),
  });
}
