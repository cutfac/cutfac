import { carriesPointer } from "./pointer-drag.ts";

/** Files dragged in from the desktop, not text or a link dragged within the page. */
const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") === true;

export function pointerTarget(event: DragEvent) {
  return event.target instanceof Element
    ? (event.target.closest<HTMLElement>("[data-pointer-target]")?.dataset.pointerTarget ?? "")
    : "";
}

/** Keep mixed transfers out of file handlers, including react-dropzone's document listeners. */
export function trackPointerDrag(show: (target: string | null) => void) {
  let current: string | null = null;

  function update(target: string | null) {
    if (current === target) return;

    current = target;
    show(target);
  }

  const reset = () => update(null);

  const onBlur = (event: FocusEvent) => {
    if (event.target === window) reset();
  };

  const guard = (event: DragEvent) => {
    if (event.type === "drop") reset();
    const transfer = event.dataTransfer;

    if (!transfer || !carriesPointer(transfer)) return;

    event.preventDefault();
    const target = pointerTarget(event);

    if (event.type !== "drop") {
      update(target);
      transfer.dropEffect = target ? "copy" : "none";
    }

    if (!target || event.type !== "drop") event.stopPropagation();
  };

  const leave = (event: DragEvent) => {
    if (event.relatedTarget === null) reset();
  };

  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };

  document.addEventListener("dragenter", guard, options);
  document.addEventListener("dragover", guard, options);
  document.addEventListener("dragleave", leave, options);
  document.addEventListener("dragend", reset, options);
  document.addEventListener("drop", guard, options);
  // A source removed during the drag won't deliver dragend. Native dragging suppresses pointermove.
  document.addEventListener("pointermove", reset, options);
  window.addEventListener("blur", onBlur, { signal: controller.signal });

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

    if (!(event.target instanceof Element && event.target.closest(DROP_TARGET) !== null)) {
      event.dataTransfer.dropEffect = "none";
    }
  });

  addEventListener("drop", (event: DragEvent) => {
    if (carriesFiles(event) || (event.dataTransfer && carriesPointer(event.dataTransfer))) {
      event.preventDefault();
    }
  });
}
