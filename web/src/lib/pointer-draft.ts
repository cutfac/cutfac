import { Schema } from "effect";

import { ItemPointer, MAX_ITEM_POINTERS } from "../../../src/core/schema.ts";

export const DraftPointer = Schema.Struct({ token: Schema.String, pointer: ItemPointer });

/** A video attached to the next request, with a token telling this attachment from a re-attach. */
export type DraftPointer = typeof DraftPointer.Type;

export type PointerDraft = ReadonlyArray<DraftPointer>;

function admits(pointers: ReadonlyArray<ItemPointer>, pointer: ItemPointer) {
  return (
    pointers.length < MAX_ITEM_POINTERS && !pointers.some((p) => p.item.id === pointer.item.id)
  );
}

export function addDraftPointer(
  draft: PointerDraft,
  pointer: ItemPointer,
  token: string,
): PointerDraft {
  return admits(requestPointers(draft), pointer) ? [...draft, { token, pointer }] : draft;
}

/** `current` with the new videos in `added` after it, up to the limit a request takes. */
export function addPointers(
  current: ReadonlyArray<ItemPointer>,
  added: ReadonlyArray<ItemPointer>,
): ReadonlyArray<ItemPointer> {
  const next = [...current];

  for (const pointer of added) if (admits(next, pointer)) next.push(pointer);

  return next.length === current.length ? current : next;
}

export function removeDraftPointer(draft: PointerDraft, id: string): PointerDraft {
  return draft.some((entry) => entry.pointer.item.id === id)
    ? draft.filter((entry) => entry.pointer.item.id !== id)
    : draft;
}

/** What stays attached once a request that took `acceptedTokens` went through. */
export function remainingPointers(
  draft: PointerDraft,
  acceptedTokens: ReadonlyArray<string> = [],
): PointerDraft {
  return draft.some((entry) => acceptedTokens.includes(entry.token))
    ? draft.filter((entry) => !acceptedTokens.includes(entry.token))
    : draft;
}

export function requestPointers(draft: PointerDraft): ItemPointer[] {
  return draft.map((entry) => entry.pointer);
}

export function pointerTokens(draft: PointerDraft): string[] {
  return draft.map((entry) => entry.token);
}
