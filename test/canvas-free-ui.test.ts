import { expect, jest, spyOn, test } from "bun:test";

import { act, createElement } from "react";
import { toast } from "sonner";

import { board, type FakeElement, installFakeWindow, main } from "./canvasWindowDom.ts";
import { noop } from "./canvasWindowFilmRow.ts";
import { page, savedAt } from "./canvasWindowPlanning.ts";
import { episode } from "./editorTabsSupport.ts";

installFakeWindow();

function textarea(element: FakeElement): FakeElement | undefined {
  if (element.localName === "textarea") return element;

  return element.children.map(textarea).find(Boolean);
}

test("a note moved during debounce keeps the typing and saves it against the new position on blur", () =>
  editNote(false));

test("a remote text edit keeps the draft on blur and a new edit saves against the remote revision", () =>
  editNote(true));

async function editNote(conflict: boolean) {
  const { ReactFlowProvider } = await import("@xyflow/react");
  const { api } = await import("../web/src/api.ts");
  const { itemStore, useItemStore } = await import("../web/src/lib/item-store.ts");
  const { freeTypes } = await import("../web/src/components/editor/canvas-free.tsx");
  const { PlanningContext } = await import("../web/src/components/editor/planning-context.ts");

  const { usePlanningController } =
    await import("../web/src/components/editor/planning-controller.tsx");

  const note = { kind: "note", id: "note", text: "Before", x: 0, y: 0, rev: 1 } as const;

  const initial = {
    ...episode(conflict ? "edited-note" : "moving-note"),
    planning: savedAt(1, [note]),
  };

  const { session, render, unmount } = await board(initial);
  const store = itemStore(initial.id, initial);
  const moved = { ...note, ...(conflict ? { text: "Theirs" } : { x: 25 }), rev: 2 };
  const text = conflict ? "My revised draft" : "My draft";
  const written = { ...moved, text, rev: 3 };
  using errors = spyOn(toast, "error").mockReturnValue("");
  using reads = spyOn(api, "item").mockResolvedValue(initial);

  using writes = spyOn(api, "changePlanning").mockResolvedValue({
    planning: savedAt(3, [written]),
    revision: "saved",
  });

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
            select: noop,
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

  try {
    await act(async () => {
      await render(createElement(Editor));
    });
    const host = main.document.body.children.at(-1)!;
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
