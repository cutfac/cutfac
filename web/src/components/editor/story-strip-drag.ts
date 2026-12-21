import { useRef, type DragEvent as ReactDragEvent } from "react";

import { usePointerDrag } from "@/components/item-pointer-provider";

import type { ItemDetail } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { pointerTarget } from "../../lib/drop-guard.ts";
import { captureFrame } from "../../lib/frame-capture.ts";
import { pointerOf } from "../../lib/item-pointer.ts";
import { partGate, type SelectionFilm } from "../../lib/part-gate.ts";
import type { Player } from "../../lib/player.ts";
import { holdFrame, releaseFrame } from "../../lib/pointer-frames.ts";
import type { CutTarget } from "../../lib/target.ts";

// A live update can remove the tile before dragend reaches it.
function holdDraggedFrame(key: string, player: Player) {
  holdFrame(key, captureFrame(player));
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };

  function finish(accepted: boolean) {
    if (controller.signal.aborted) return;
    controller.abort();

    if (!accepted) releaseFrame(key);
  }

  document.addEventListener("drop", (event) => finish(!!pointerTarget(event)), options);
  document.addEventListener(
    "dragend",
    (event) => finish(event.dataTransfer?.dropEffect === "copy"),
    options,
  );
  document.addEventListener("pointermove", () => finish(false), options);
  document.addEventListener("dragstart", () => finish(false), options);

  return finish;
}

export function useStripDrag(
  item: ItemDetail,
  player: Player,
  revision: string,
  film: SelectionFilm,
) {
  const drag = usePointerDrag();
  const dragging = useRef<ReturnType<typeof holdDraggedFrame>>(null);
  const gate = partGate({ item, revision, film, off: useMessages().pointers.gripOff });

  return (cut: CutTarget) => ({
    draggable: "revision" in gate,
    onDragStart(event: ReactDragEvent<HTMLButtonElement>) {
      dragging.current?.(false);
      dragging.current = null;

      if ("reason" in gate) return event.preventDefault();
      const { start: timecode, end, ...shot } = cut;
      const key = crypto.randomUUID();
      drag(event, {
        ...pointerOf({ id: item.id, created: item.doc.created }),
        part: { key, revision: gate.revision, timecode, end, shot },
      });

      if (event.defaultPrevented) return;

      if (player.position >= timecode && player.position < end)
        dragging.current = holdDraggedFrame(key, player);

      event.dataTransfer.setDragImage?.(event.currentTarget, 14, 14);
    },
    onDragEnd(event: ReactDragEvent<HTMLButtonElement>) {
      dragging.current?.(event.dataTransfer.dropEffect === "copy");
      dragging.current = null;
    },
  });
}
