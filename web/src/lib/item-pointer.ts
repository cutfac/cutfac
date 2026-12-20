import type { ItemPointer } from "../api.ts";

export const ITEM_POINTER_MIME = "application/x-cutfac-pointer";

export function pointerOf(item: {
  readonly id: string;
  readonly created?: string | undefined;
}): ItemPointer {
  const { id, created } = item;

  return { kind: "item", item: created === undefined ? { id } : { id, created } };
}

export interface PointerInput {
  /** The video being edited; a drop or pick of itself is refused in the board. */
  readonly ownerId?: string | undefined;
  readonly pointers: ReadonlyArray<ItemPointer>;
  readonly onAdd: (pointer: ItemPointer) => void;
  readonly onRemove: (id: string) => void;
}
