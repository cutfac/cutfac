import type { AgentChoice, EditInput, ItemDetail, ItemPointer, ModelSettings } from "../api.ts";

export interface FirstDraft {
  readonly message: string;
  readonly agent: AgentChoice;
  readonly settings: ModelSettings;
  readonly versions: number;
  readonly attachments: readonly string[];
  readonly pointers: readonly ItemPointer[];
  readonly creative: EditInput["creative"];
  readonly attempt: { readonly requestKey: string; readonly fingerprint: string } | undefined;
}

type Receive = (pointers: ReadonlyArray<ItemPointer>, first?: FirstDraft) => void;

const waiting = new Map<string, { pointers: ItemPointer[]; first?: FirstDraft }>();

const composers = new Map<string, Receive>();

export const requestKeys = new Map<string, string>();

export function alreadyPosted(item: ItemDetail, { attempt }: FirstDraft): boolean {
  if (!attempt || !item.doc.feedback.some((entry) => entry.requestKey === attempt.requestKey))
    return false;

  if (requestKeys.get(attempt.fingerprint) === attempt.requestKey)
    requestKeys.delete(attempt.fingerprint);

  return true;
}

export function handPointer(toItemId: string, pointer: ItemPointer): void {
  const receive = composers.get(toItemId);

  if (receive) return receive([pointer]);
  const pending = waiting.get(toItemId);

  if (pending) pending.pointers.push(pointer);
  else waiting.set(toItemId, { pointers: [pointer] });
}

export function handFirstDraft(toItemId: string, first: FirstDraft): void {
  const receive = composers.get(toItemId);

  if (receive) return receive(first.pointers, first);
  waiting.set(toItemId, { pointers: waiting.get(toItemId)?.pointers ?? [], first });
}

export function takeHandedPointers(itemId: string, listener: Receive): () => void {
  composers.set(itemId, listener);
  const pending = waiting.get(itemId);

  if (pending) {
    waiting.delete(itemId);

    if (pending.first) listener(pending.first.pointers, pending.first);

    if (pending.pointers.length > 0) listener(pending.pointers);
  }

  return () => {
    if (composers.get(itemId) === listener) composers.delete(itemId);
  };
}

export function clearHandedPointers(): ItemPointer[] {
  const pending = [...waiting.values()].flatMap(({ pointers, first }) => [
    ...pointers,
    ...(first?.pointers ?? []),
  ]);

  waiting.clear();
  requestKeys.clear();

  return pending;
}
