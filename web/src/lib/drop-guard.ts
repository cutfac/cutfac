import { Predicate } from "effect";

import { carriesPointer } from "./pointer-drag.ts";

/** Files dragged in from the desktop, not text or a link dragged within the page. */
const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") === true;

const elementOf = (target: EventTarget | null): Element | null => {
  const candidate = target;

  if (
    !Predicate.isObject(candidate) ||
    candidate.nodeType !== 1 ||
    !Predicate.isFunction(candidate.closest)
  )
    return null;

  // SAFETY: Element nodes with closest can belong to a popup's separate Element prototype.
  return target as Element;
};

export function pointerTarget(event: DragEvent) {
  return (
    elementOf(event.target)?.closest<HTMLElement>("[data-pointer-target]")?.dataset.pointerTarget ??
    ""
  );
}

/** Keep mixed transfers out of file handlers, including react-dropzone's document listeners. */
export function trackPointerDrag(show: (target: string | null) => void, view: Window = window) {
  const doc = view.document ?? document;
  const reset = () => show(null);

  const onBlur = (event: FocusEvent) => {
    if (event.target === view) reset();
  };

  const guard = (event: DragEvent) => {
    if (event.type === "drop") reset();
    const transfer = event.dataTransfer;

    if (!transfer || !carriesPointer(transfer)) return;

    event.preventDefault();
    const target = pointerTarget(event);

    if (event.type !== "drop") {
      show(target);
      transfer.dropEffect = target ? "copy" : "none";
    }

    if (!target || event.type !== "drop") event.stopPropagation();
  };

  const leave = (event: DragEvent) => {
    if (event.relatedTarget === null) reset();
  };

  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };

  doc.addEventListener("dragenter", guard, options);
  doc.addEventListener("dragover", guard, options);
  doc.addEventListener("dragleave", leave, options);
  doc.addEventListener("dragend", reset, options);
  doc.addEventListener("drop", guard, options);
  // A source removed during the drag won't deliver dragend. Native dragging suppresses pointermove.
  doc.addEventListener("pointermove", reset, options);
  view.addEventListener("blur", onBlur, { signal: controller.signal });

  return () => controller.abort();
}

/** Drop areas carry this attribute; a file may only be let go over one of them. */
const DROP_TARGET = "[data-drop-target]";

/**
 * A file let go anywhere but a drop area would open in the window and replace the board. Outside
 * the drop areas the drag shows that the file will not go in, and a drop there does nothing.
 */
export function installDropGuard() {
  addEventListener("dragover", (event: DragEvent) => {
    if (!carriesFiles(event) || event.dataTransfer === null) return;

    event.preventDefault();

    if (!elementOf(event.target)?.closest(DROP_TARGET)) {
      event.dataTransfer.dropEffect = "none";
    }
  });

  addEventListener("drop", (event: DragEvent) => {
    if (carriesFiles(event) || (event.dataTransfer && carriesPointer(event.dataTransfer))) {
      event.preventDefault();
    }
  });
}
