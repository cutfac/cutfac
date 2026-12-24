import { Option } from "effect";
import { act, createElement, createRef, useLayoutEffect, useRef } from "react";

import type { ItemPointer } from "../web/src/api.ts";
import type { ComposerProps } from "../web/src/components/editor/composer.tsx";
import type { CommandDialog } from "../web/src/components/ui/command.tsx";
import { takeHandedPointers } from "../web/src/lib/pointer-handoff.ts";
import {
  Host,
  noop,
  restorePointerDragHost,
  setupPointerDragHost,
  type transfer,
} from "./itemPointerDragSupport.ts";

class EditorNode extends Host {
  override style = { setProperty: noop };

  contains(node: Host | null) {
    for (let child = node; child; child = child.parentNode) if (child === this) return true;

    return false;
  }

  hasAttribute(name: string) {
    return this.attrs.has(name);
  }

  focus() {
    Object.assign(document, { activeElement: this });
  }

  select() {}

  getRootNode() {
    return this.ownerDocument;
  }

  insertBefore(child: Host, before: Host) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.children.splice(this.children.indexOf(before), 0, child);
  }
}

export function nativeDrag(host: Host) {
  return async (type: string, target: Host, dataTransfer: ReturnType<typeof transfer>) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer, relatedTarget: null });
    Object.defineProperty(event, "target", { value: target });
    // Flush capture updates and microtasks, but don't yield to timers mid-dispatch as awaiting act does.
    act(() => {
      document.dispatchEvent(event);
    });
    await Promise.resolve();

    return type === "dragover" ? event : host.dispatch(event, target);
  };
}

export function take(id: string) {
  const taken: ItemPointer[] = [];
  takeHandedPointers(id, (incoming) => taken.push(...incoming))();

  return taken;
}

const saved = new Map<string, PropertyDescriptor | undefined>();

export async function setupEditorDragHost() {
  await setupPointerDragHost();

  for (const key of ["HTMLElement", "requestAnimationFrame"])
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));

  const animation = {
    requestAnimationFrame: (frame: FrameRequestCallback) =>
      setTimeout(() => frame(performance.now()), 0),
    cancelAnimationFrame: clearTimeout,
  };

  Object.assign(globalThis, { HTMLElement: Host, ...animation });
  Object.assign(window, { Element: Host, HTMLElement: Host, ...animation });
  Object.assign(ResizeObserver.prototype, { disconnect: noop });
  Object.assign(document, { createElement: (name: string) => new EditorNode(name.toUpperCase()) });
}

export function restoreEditorDragHost() {
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }

  restorePointerDragHost();
}

export function InlineDialog({
  open,
  children,
  onOpenChangeComplete,
}: Parameters<typeof CommandDialog>[0]) {
  const previous = useRef(open);

  useLayoutEffect(() => {
    if (previous.current && !open) onOpenChangeComplete?.(false);
    previous.current = open;
  }, [open, onOpenChangeComplete]);

  return createElement("div", null, open && children);
}

export async function composerNode(
  props: Pick<ComposerProps, "item" | "target"> & Partial<ComposerProps>,
) {
  const { Composer } = await import("../web/src/components/editor/composer.tsx");

  return createElement(Composer, {
    media: undefined,
    hasContent: true,
    statuses: undefined,
    agent: "queue",
    picks: { claude: {}, codex: {}, opencode: {}, antigravity: {}, queue: {} },
    onPick: noop,
    running: false,
    steering: false,
    prompt: { answering: false, suggestion: Option.none() },
    files: { paths: [], uploading: 0, add: noop, attach: noop, detach: noop, clear: noop },
    onRun: noop,
    onClearTarget: noop,
    onStop: noop,
    inputRef: createRef<HTMLTextAreaElement>(),
    reuse: createRef<(text: string) => void>(),
    ...props,
  });
}
