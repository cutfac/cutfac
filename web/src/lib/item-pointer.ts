import type { PointerPart } from "../../../src/core/schema.ts";
import type { ItemPointer } from "../api.ts";
import type { Messages } from "../i18n/index.ts";
import { describeRequestTarget } from "./target.ts";

export { pointerKey } from "../../../src/core/schema.ts";

export const ITEM_POINTER_MIME = "application/x-cutfac-pointer";

export function pointerOf(item: {
  readonly id: string;
  readonly created?: string | undefined;
}): ItemPointer {
  const { id, created } = item;

  return { kind: "item", item: created === undefined ? { id } : { id, created } };
}

export const wholeVersion = (part: PointerPart) =>
  part.timecode === undefined &&
  part.end === undefined &&
  part.region === undefined &&
  part.shot === undefined;

export const partLabel = (part: PointerPart, t: Messages): string => {
  if (wholeVersion(part)) return t.pointers.version;
  const { timecode, end, region, shot } = part;

  return describeRequestTarget(
    {
      ...(timecode !== undefined && { start: timecode }),
      ...(end !== undefined && { end }),
      ...(region !== undefined && { region }),
    },
    shot,
    t.target.boxAt,
    t.strip.cutsLabel,
  );
};

/** The video's `title`, followed by where in it when `pointer` is to a part. */
export const pointerName = (pointer: ItemPointer, title: string, t: Messages): string =>
  pointer.part ? `${title} · ${partLabel(pointer.part, t)}` : title;

export interface PointerInput {
  /** The video being edited; a drop or pick of itself is refused in the board. */
  readonly ownerId?: string | undefined;
  readonly pointers: ReadonlyArray<ItemPointer>;
  readonly onAdd: (pointer: ItemPointer) => void;
  /** Takes off the attachment whose `pointerKey` is `key`. */
  readonly onRemove: (key: string) => void;
}
