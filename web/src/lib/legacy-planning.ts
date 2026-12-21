import type { PlanningChange } from "../../../src/core/planning.ts";
import { api, type ItemDetail } from "../api.ts";
import { itemStore, StoreUncertain } from "./item-store.ts";

export async function changePlanning(
  item: ItemDetail,
  change: PlanningChange,
  signal?: AbortSignal,
) {
  const store = itemStore(item.id, item);
  const { ticket, ifMatch } = store.snapshot(["planning"]);

  if (ifMatch.owner !== (item.doc.created ?? "")) throw new StoreUncertain();
  const result = await api.changePlanning(item.id, change, signal, ifMatch);
  signal?.throwIfAborted();
  const current = await store.acceptPlanning(ticket, result);

  if (!current?.planning) throw new StoreUncertain();

  return current.planning;
}
