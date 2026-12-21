import { Option, Schema } from "effect";

import type { Terminal } from "./canvasFigure.ts";
import { fnv1a } from "./fileName.ts";
import { CanvasItem } from "./planningCanvas.ts";

/** The item with its fields in the schema's order, whatever order it was built in. */
const ordered = (item: CanvasItem): CanvasItem =>
  Option.getOrElse(Schema.encodeOption(CanvasItem)(item), () => item);

const bound = ({ bind }: Terminal) => ({ bind });

/**
 * What someone wrote on an item, apart from where it sits. Laying out alternatives moves items,
 * a new storyboard version moves a row on, and a moved cut moves the arrows bound to it, all
 * without a new revision stamp; a move someone makes still shows in the stamp.
 */
const written = (item: CanvasItem) => {
  const { rev: _rev, x: _x, y: _y, ...content } = ordered(item);

  if (content.kind === "row") {
    const { version: _version, ...row } = content;

    return row;
  }

  if (content.kind !== "arrow") return content;

  return { ...content, start: bound(content.start), end: bound(content.end) };
};

/**
 * What a canvas item holds: equal for the same content whatever its key order, and different once
 * anyone rewrites it, even after a restore moves the planning counter back.
 */
export const canvasFingerprint = (item: CanvasItem) => fnv1a(JSON.stringify(written(item)));

/** The fingerprints of the items a request on `selected` (none: the whole canvas) may change. */
export const canvasFingerprints = (
  items: ReadonlyArray<CanvasItem>,
  selected: ReadonlyArray<string>,
): Record<string, string> => {
  const chosen = new Set(selected);

  return Object.fromEntries(
    items.flatMap((item) =>
      chosen.size === 0 || chosen.has(item.id) ? [[item.id, canvasFingerprint(item)]] : [],
    ),
  );
};
