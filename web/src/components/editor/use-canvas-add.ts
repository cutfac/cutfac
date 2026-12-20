import { useReactFlow, useViewportStore } from "@xyflow/react";

import {
  defaultItemSize,
  placeFreeItem,
  rowSize,
  type ActiveRowSelection,
  type CanvasBox,
} from "./canvas-board.ts";
import { usePlanning } from "./planning-context.ts";

export function useCanvasAdd(boxes: readonly CanvasBox[], active: ActiveRowSelection) {
  const { sendOps, references, requestNoteFocus } = usePlanning()!;
  const flow = useReactFlow();
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);

  function placeNew(kind: "note" | "reference") {
    const occupied =
      active.id === undefined
        ? [...boxes, { x: active.x, y: active.y, ...rowSize(active.count) }]
        : boxes;

    const at = placeFreeItem(
      flow.getViewport(),
      { width, height },
      defaultItemSize(kind),
      occupied,
    );

    return { x: Math.round(at.x), y: Math.round(at.y) };
  }

  function addNote() {
    const id = crypto.randomUUID();
    const at = placeNew("note");

    requestNoteFocus(id);
    void sendOps([{ op: "add", item: { id, kind: "note", ...at, text: "" } }]);
  }

  function addReference(path: string) {
    const at = placeNew("reference");

    void sendOps([
      { op: "add", item: { id: crypto.randomUUID(), kind: "reference", ...at, path } },
    ]);
  }

  return {
    addNote,
    addReference,
    references: references.toSorted(
      (a, b) => Number(b.kind === "image") - Number(a.kind === "image"),
    ),
  };
}
