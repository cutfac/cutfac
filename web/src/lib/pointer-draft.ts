import { Schema } from "effect";

import { ItemPointer, MAX_ITEM_POINTERS, pointerKey } from "../../../src/core/schema.ts";

export const DraftPointer = Schema.Struct({ token: Schema.String, pointer: ItemPointer });

/**
 * A video, or a part of one, attached to the next request, with a token telling this attachment
 * from a re-attach.
 */
export type DraftPointer = typeof DraftPointer.Type;

export type PointerDraft = ReadonlyArray<DraftPointer>;

function admits(pointers: ReadonlyArray<ItemPointer>, pointer: ItemPointer) {
  const key = pointerKey(pointer);

  return pointers.length < MAX_ITEM_POINTERS && !pointers.some((p) => pointerKey(p) === key);
}

export function addDraftPointer(
  draft: PointerDraft,
  pointer: ItemPointer,
  token: string,
): PointerDraft {
  return admits(requestPointers(draft), pointer) ? [...draft, { token, pointer }] : draft;
}

/** `current` with the new attachments in `added` after it, up to the limit a request takes. */
export function addPointers(
  current: ReadonlyArray<ItemPointer>,
  added: ReadonlyArray<ItemPointer>,
): ReadonlyArray<ItemPointer> {
  const next = [...current];

  for (const pointer of added) if (admits(next, pointer)) next.push(pointer);

  return next.length === current.length ? current : next;
}

function withoutFrame(pointer: ItemPointer): ItemPointer {
  if (pointer.part?.frame === undefined) return pointer;

  const { frame: _, ...part } = pointer.part;

  return { ...pointer, part };
}

/**
 * A draft as storage keeps it, written or read back: each attachment once, up to the limit, and no
 * frame staged for a send, which the server lets go of.
 */
export function storedDraft(saved: PointerDraft): PointerDraft {
  return saved.reduce<PointerDraft>(
    (draft, { token, pointer }) => addDraftPointer(draft, withoutFrame(pointer), token),
    [],
  );
}

/** `draft` without the attachment whose `pointerKey` is `key`. */
export function removeDraftPointer(draft: PointerDraft, key: string): PointerDraft {
  return draft.some((entry) => pointerKey(entry.pointer) === key)
    ? draft.filter((entry) => pointerKey(entry.pointer) !== key)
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
