import { createContext, useContext, useEffect, type DragEvent as ReactDragEvent } from "react";

import { videoId } from "../../../src/core/sceneSchema.ts";
import type { ItemPointer } from "../../../src/core/schema.ts";
import { writePointerDrag } from "../lib/pointer-drag.ts";

export interface DragOrigin {
  source: string;
  tab: boolean;
}

export interface DragSession {
  id: string;
  start: (origin: DragOrigin, from: Document) => void;
  finish: () => void;
  registerWindow: (view: Window) => () => void;
}

export const PointerDragSession = createContext<DragSession | null>(null);

export function usePointerDragWindow(view: Window | undefined) {
  const session = useContext(PointerDragSession);
  useEffect(() => {
    if (view && view !== window) return session?.registerWindow(view);
  }, [view, session]);
}

export function usePointerDrag(origin?: "tab") {
  const session = useContext(PointerDragSession);

  return (event: ReactDragEvent, pointer: ItemPointer) => {
    if (session === null) event.preventDefault();
    else {
      writePointerDrag(event.dataTransfer, session.id, pointer);

      if (!event.defaultPrevented)
        session.start(
          { source: videoId(pointer.item.id), tab: origin === "tab" },
          event.currentTarget.ownerDocument,
        );
    }
  };
}
