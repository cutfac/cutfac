import type { PointerPart } from "../../../src/core/schema.ts";
import type { ItemPointer } from "../api.ts";
import { describeTarget } from "./target.ts";

export { pointerKey } from "../../../src/core/schema.ts";

export const ITEM_POINTER_MIME = "application/x-cutfac-pointer";

export function pointerOf(item: {
  readonly id: string;
  readonly created?: string | undefined;
}): ItemPointer {
  const { id, created } = item;

  return { kind: "item", item: created === undefined ? { id } : { id, created } };
}

/** Where in its video a part is: `0:03.0–0:05.0`, `0:04.0`, `box at 0:04.0`. */
export const partLabel = (
  { timecode, end, region }: PointerPart,
  boxAt: (time: string) => string,
): string =>
  describeTarget(
    {
      ...(timecode !== undefined && { start: timecode }),
      ...(end !== undefined && { end }),
      ...(region !== undefined && { region }),
    },
    boxAt,
  );

/** The video's `title`, followed by where in it when `pointer` is to a part. */
export const pointerName = (
  pointer: ItemPointer,
  title: string,
  boxAt: (time: string) => string,
): string => (pointer.part ? `${title} · ${partLabel(pointer.part, boxAt)}` : title);

export interface PointerInput {
  /** The video being edited; a drop or pick of itself is refused in the board. */
  readonly ownerId?: string | undefined;
  readonly pointers: ReadonlyArray<ItemPointer>;
  readonly onAdd: (pointer: ItemPointer) => void;
  /** Takes off the attachment whose `pointerKey` is `key`. */
  readonly onRemove: (key: string) => void;
}
