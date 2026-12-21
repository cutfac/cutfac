import type { ItemPointer } from "../api.ts";

type Receive = (pointers: ReadonlyArray<ItemPointer>) => void;

const waiting = new Map<string, ItemPointer[]>();

const composers = new Map<string, Receive>();

export function handPointer(toItemId: string, pointer: ItemPointer): void {
  const receive = composers.get(toItemId);

  if (receive) return receive([pointer]);
  const pending = waiting.get(toItemId);

  if (pending) pending.push(pointer);
  else waiting.set(toItemId, [pointer]);
}

export function takeHandedPointers(itemId: string, listener: Receive): () => void {
  composers.set(itemId, listener);
  const pending = waiting.get(itemId);

  if (pending) {
    waiting.delete(itemId);
    listener(pending);
  }

  return () => {
    if (composers.get(itemId) === listener) composers.delete(itemId);
  };
}

export function clearHandedPointers(): ItemPointer[] {
  const pending = [...waiting.values()].flat();
  waiting.clear();

  return pending;
}
