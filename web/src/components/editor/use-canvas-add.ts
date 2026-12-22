import { useOptionsStore, useReactFlow, useViewportStore } from "@xyflow/react";
import { useEffect, useRef } from "react";

import {
  defaultItemSize,
  occupiedBoxes,
  placeFreeItem,
  type ActiveRowSelection,
  type CanvasBox,
  type Place,
} from "./canvas-board.ts";
import { usePlanning } from "./planning-context.ts";

export function useCanvasAdd(boxes: readonly CanvasBox[], active: ActiveRowSelection) {
  const { sendOps, references, requestNoteFocus } = usePlanning()!;
  const flow = useReactFlow();
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);
  const domNode = useOptionsStore((s) => s.domNode);
  const lastPointer = useRef<{ x: number; y: number } | undefined>(undefined);

  useEffect(() => {
    if (domNode === null) return;

    const move = (event: PointerEvent) => {
      lastPointer.current = { x: event.clientX, y: event.clientY };
    };

    const leave = () => {
      lastPointer.current = undefined;
    };

    domNode.addEventListener("pointermove", move);
    domNode.addEventListener("pointerleave", leave);

    return () => {
      domNode.removeEventListener("pointermove", move);
      domNode.removeEventListener("pointerleave", leave);
    };
  }, [domNode]);

  function placeNew(kind: "note" | "reference", anchor?: Place) {
    const at = placeFreeItem(
      flow.getViewport(),
      { width, height },
      defaultItemSize(kind),
      occupiedBoxes(boxes, active),
      undefined,
      anchor,
    );

    return { x: Math.round(at.x), y: Math.round(at.y) };
  }

  function addNote() {
    const id = crypto.randomUUID();
    const pointer = lastPointer.current;
    const anchor = pointer === undefined ? undefined : flow.screenToFlowPosition(pointer);
    const at = placeNew("note", anchor);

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
