import { expect, jest, spyOn, test } from "bun:test";

import { act, createElement } from "react";
import { toast } from "sonner";

import { board, FakeElement, type FakeNode, installFakeWindow, main } from "./canvasWindowDom.ts";
import { noop } from "./canvasWindowFilmRow.ts";
import { page, savedAt } from "./canvasWindowPlanning.ts";
import { episode } from "./editorTabsSupport.ts";

installFakeWindow();

function textarea(element: FakeElement): FakeElement | undefined {
  if (element.localName === "textarea") return element;

  return element.children.map(textarea).find(Boolean);
}

function elements(root: FakeElement): FakeElement[] {
  return root.children.flatMap((node) => [node, ...elements(node)]);
}

function classTokens(element: FakeElement): string[] {
  return (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

function blockedByPointerEvents(element: FakeElement): boolean {
  for (let node: FakeNode | null = element; node !== null; node = node.parentNode) {
    if (node instanceof FakeElement && classTokens(node).includes("pointer-events-none"))
      return true;
  }

  return false;
}

function matchesSelector(element: FakeElement, selector: string): boolean {
  return selector.split(",").some((part) => {
    const trimmed = part.trim();
    const attribute = /^\[([^\]]+)\]$/.exec(trimmed);

    return attribute ? element.hasAttribute(attribute[1]!) : element.localName === trimmed;
  });
}

function patchClosest(element: FakeElement): FakeElement {
  element.closest = (selector: string) => {
    for (let node: FakeNode | null = element; node !== null; node = node.parentNode)
      if (node instanceof FakeElement && matchesSelector(node, selector)) return node;

    return null;
  };

  return element;
}

function pointerEvent(
  type: string,
  target: FakeElement | undefined,
  init: { readonly x?: number; readonly y?: number; readonly shiftKey?: boolean } = {},
) {
  const event = new Event(type, { bubbles: true });

  Object.assign(event, {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: init.x ?? 0,
    clientY: init.y ?? 0,
    shiftKey: init.shiftKey ?? false,
  });

  if (target !== undefined) Object.defineProperty(event, "target", { value: target });

  return event;
}

async function renderNote(id: string, select: (shift: boolean) => void = noop) {
  const { ReactFlowProvider } = await import("@xyflow/react");
  const { api } = await import("../web/src/api.ts");
  const { useItemStore } = await import("../web/src/lib/item-store.ts");
  const { freeTypes } = await import("../web/src/components/editor/canvas-free.tsx");
  const { PlanningContext } = await import("../web/src/components/editor/planning-context.ts");

  const { usePlanningController } =
    await import("../web/src/components/editor/planning-controller.tsx");

  const note = { kind: "note", id: "note", text: "Before", x: 0, y: 0, rev: 1 } as const;
  const initial = { ...episode(id), planning: savedAt(1, [note]) };
  const { session, render, unmount } = await board(initial);
  const reads = spyOn(api, "item").mockResolvedValue(initial);

  function Editor() {
    const { data = initial } = useItemStore(initial.id, session);

    const planning = usePlanningController({
      page: { ...page, book: data.planning! },
      item: data,
      onRun: noop,
      settings: {},
      busy: false,
      agent: "claude",
    });

    const item = planning.canvas.items.find((entry) => entry.kind === "note")!;

    return createElement(
      PlanningContext,
      { value: planning },
      createElement(
        ReactFlowProvider,
        null,
        createElement(freeTypes.free, {
          data: {
            item,
            locked: false,
            canDrag: true,
            selected: false,
            select,
            removeOps: () => [],
          },
          id: item.id,
          type: "free",
          dragging: false,
          zIndex: 0,
          selectable: true,
          deletable: true,
          selected: false,
          draggable: true,
          isConnectable: false,
          positionAbsoluteX: item.x,
          positionAbsoluteY: item.y,
        }),
      ),
    );
  }

  await act(async () => {
    await render(createElement(Editor));
  });
  const host = main.document.body.children.at(-1)!;

  return {
    note,
    initial,
    host,
    reads,
    unmount: async () => {
      try {
        await unmount();
      } finally {
        reads.mockRestore();
      }
    },
  };
}

test("an unselected sticky note exposes an interactive drag strip with its label and remove outside it", async () => {
  const { en } = await import("../web/src/i18n/en.tsx");
  const { host, unmount } = await renderNote("sticky-note");

  try {
    const nodes = elements(host);
    const header = nodes.find((node) => node.localName === "header")!;
    const grip = nodes.find((node) => node.getAttribute("data-canvas-grip") !== null)!;
    const remove = nodes.find((node) => node.getAttribute("aria-label") === en.canvas.removeItem)!;
    const field = textarea(host);

    expect(header.contains(grip)).toBe(true);
    expect(grip.textContent).toContain(en.canvas.note);
    expect(blockedByPointerEvents(grip)).toBe(false);
    expect(remove).toBeDefined();
    expect(grip.contains(remove)).toBe(false);
    expect(header.contains(remove)).toBe(true);
    expect(blockedByPointerEvents(remove)).toBe(true);
    expect(field).toBeDefined();
    expect(field?.getAttribute("disabled")).toBeNull();
    expect(field?.getAttribute("readonly")).toBeNull();
    expect(field?.getAttribute("aria-label")).toBe(en.canvas.note);
    expect(nodes.every((node) => !classTokens(node).includes("cursor-pointer"))).toBe(true);
  } finally {
    await unmount();
  }
});

test("clicking or shift-clicking the note header selects it unless the pointer drags", async () => {
  const selected: boolean[] = [];
  const { host, unmount } = await renderNote("header-select", (shift) => selected.push(shift));

  try {
    const nodes = elements(host);

    const grip = patchClosest(
      nodes.find((node) => node.getAttribute("data-canvas-grip") !== null)!,
    );

    const label = patchClosest(grip.children.at(-1)!);

    await act(async () => {
      host.dispatchEvent(pointerEvent("pointerdown", label, { x: 10, y: 10 }));
      main.dispatchEvent(pointerEvent("pointerup", undefined, { x: 10, y: 10 }));
    });
    expect(selected).toEqual([false]);

    await act(async () => {
      host.dispatchEvent(pointerEvent("pointerdown", label, { x: 10, y: 10, shiftKey: true }));
      main.dispatchEvent(pointerEvent("pointerup", undefined, { x: 10, y: 10 }));
    });
    expect(selected).toEqual([false, true]);

    await act(async () => {
      host.dispatchEvent(pointerEvent("pointerdown", grip, { x: 10, y: 10 }));
      main.dispatchEvent(pointerEvent("pointermove", undefined, { x: 12, y: 10 }));
      main.dispatchEvent(pointerEvent("pointerup", undefined, { x: 12, y: 10 }));
    });
    expect(selected).toEqual([false, true]);

    await act(async () => {
      host.dispatchEvent(pointerEvent("pointerdown", grip, { x: 10, y: 10 }));
      main.dispatchEvent(pointerEvent("pointerup", undefined, { x: 12, y: 10 }));
    });
    expect(selected).toEqual([false, true]);
  } finally {
    await unmount();
  }
});

test("a 1px grip movement selects the note while a 2px movement does not", async () => {
  const selected: boolean[] = [];
  const { host, unmount } = await renderNote("threshold-select", (shift) => selected.push(shift));

  try {
    const grip = patchClosest(
      elements(host).find((node) => node.getAttribute("data-canvas-grip") !== null)!,
    );

    await act(async () => {
      host.dispatchEvent(pointerEvent("pointerdown", grip, { x: 10, y: 10 }));
      main.dispatchEvent(pointerEvent("pointermove", undefined, { x: 11, y: 10 }));
      main.dispatchEvent(pointerEvent("pointerup", undefined, { x: 11, y: 10 }));
    });
    expect(selected).toEqual([false]);

    await act(async () => {
      host.dispatchEvent(pointerEvent("pointerdown", grip, { x: 10, y: 10 }));
      main.dispatchEvent(pointerEvent("pointermove", undefined, { x: 12, y: 10 }));
      main.dispatchEvent(pointerEvent("pointerup", undefined, { x: 12, y: 10 }));
    });
    expect(selected).toEqual([false]);
  } finally {
    await unmount();
  }
});

test("a note moved during debounce keeps the typing and saves it against the new position on blur", () =>
  editNote(false));

test("a remote text edit keeps the draft on blur and a new edit saves against the remote revision", () =>
  editNote(true));

async function editNote(conflict: boolean) {
  const { api } = await import("../web/src/api.ts");
  const { itemStore } = await import("../web/src/lib/item-store.ts");

  const { note, initial, host, reads, unmount } = await renderNote(
    conflict ? "edited-note" : "moving-note",
  );

  const store = itemStore(initial.id, initial);
  const moved = { ...note, ...(conflict ? { text: "Theirs" } : { x: 25 }), rev: 2 };
  const text = conflict ? "My revised draft" : "My draft";
  const written = { ...moved, text, rev: 3 };
  using errors = spyOn(toast, "error").mockReturnValue("");

  using writes = spyOn(api, "changePlanning").mockResolvedValue({
    planning: savedAt(3, [written]),
    revision: "saved",
  });

  try {
    const field = Object.assign(textarea(host)!, { attachEvent: noop, detachEvent: noop });

    const dispatch = (name: string) =>
      act(async () => {
        const event = new Event(name, { bubbles: true });
        Object.defineProperty(event, "target", { value: field });
        host.dispatchEvent(event);
      });

    jest.useFakeTimers();
    await dispatch("focusin");
    const input = Object.assign(field, { value: "My draft" });
    await dispatch("keydown");
    reads.mockResolvedValue({
      ...initial,
      planning: savedAt(2, [moved]),
      revisions: { ...initial.revisions, planning: "moved" },
    });
    await act(() => store.refresh());
    await act(async () => jest.advanceTimersByTime(500));
    expect(errors).toHaveBeenCalledTimes(1);
    expect(writes).not.toHaveBeenCalled();
    expect(input.value).toBe("My draft");
    await dispatch("focusout");

    if (conflict) {
      expect(writes).not.toHaveBeenCalled();
      expect(input.value).toBe("My draft");
      expect(store.data?.planning?.canvas?.items).toEqual([moved]);

      await dispatch("focusin");
      input.value = text;
      await dispatch("keydown");
      await act(async () => jest.advanceTimersByTime(500));
    }

    expect(writes.mock.calls[0]?.[1]).toMatchObject({
      ops: [{ op: "write", id: note.id, text, expected: { rev: 2 } }],
    });
    expect(writes.mock.calls[0]?.[3]?.planning).toBe("moved");
    expect(store.data?.planning?.canvas?.items).toEqual([written]);
    expect(errors).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
    await unmount();
  }
}
