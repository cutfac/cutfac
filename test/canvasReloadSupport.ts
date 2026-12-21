import { jest } from "bun:test";

import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { ItemDetail } from "../web/src/api.ts";
import type { BoardPage } from "../web/src/components/editor/creative-page.ts";
import type { usePlanningController } from "../web/src/components/editor/planning-controller.tsx";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import { shotOf } from "./adoptionFixtures.ts";
import { episode } from "./editorTabsSupport.ts";

const plan = { title: "Door", why: "Open", shots: [shotOf("door", 1)] };

const page: BoardPage = {
  kind: "board",
  key: "original",
  feedback: { id: "source", at: "1", author: "user", status: "resolved", body: "Plan" },
  book: { version: 1, created: "1", versions: [], drafts: [] },
  parent: undefined,
  saved: undefined,
  version: undefined,
  approval: false,
  question: false,
  pending: false,
  queued: false,
  base: plan,
  plan,
  edit: undefined,
  updated: false,
  compare: undefined,
  creative: { kind: "board" },
};

const roots: Root[] = [];

/** Stands in for the browser globals the board reads; returns what unmounts and restores them. */
export async function stubBrowser() {
  const { window, location, document } = globalThis;
  const { languages } = navigator;

  await import("sonner");
  Object.assign(globalThis, {
    window: { HTMLIFrameElement: EventTarget, addEventListener() {}, removeEventListener() {} },
    location: { search: "?api=http://cutfac.test" },
    document: { documentElement: {} },
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.assign(navigator, { languages: ["en"] });

  return () => {
    act(() => {
      for (const root of roots.splice(0)) root.unmount();
    });
    Object.assign(globalThis, { window, location, document });
    Object.assign(navigator, { languages });
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  };
}

/** Lets the promise chains started by a request run on to whatever they wait for next. */
export async function flush() {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
}

type Planning = ReturnType<typeof usePlanningController>;

/** Mounts the planning board of a new item without a DOM; returns its controller and what it published. */
export async function mountBoard(
  id: string,
  options: { page?: BoardPage; session?: EditorSession } = {},
) {
  const { usePlanningController } =
    await import("../web/src/components/editor/planning-controller.tsx");

  const { EditorContext } = await import("../web/src/lib/editor-context.ts");
  const item = episode(id);
  const session = options.session ?? new EditorSession();
  const mounted: Planning[] = [];
  const published: ItemDetail[] = [];

  session.rememberItem(item);

  function Board() {
    const planning = usePlanningController({
      page: options.page ?? page,
      item,
      onItem: (next) => {
        published.push(next);
      },
      onRun: () => {},
      agent: "claude",
      settings: {},
      busy: false,
    });

    useEffect(() => {
      mounted.push(planning);
    });

    return null;
  }

  const container: Pick<Document, "nodeType" | "addEventListener"> = {
    nodeType: 9,
    addEventListener() {},
  };

  // SAFETY: The board renders no DOM nodes; only React's root event setup needs a container.
  const root = createRoot(container as Document);

  roots.push(root);
  act(() => root.render(createElement(EditorContext, { value: session }, createElement(Board))));

  const planning = mounted.at(-1);

  if (planning === undefined) throw new Error("The board didn't mount.");

  return { item, planning, published };
}

/**
 * Adds a note through the board and moves the clock on by each of `waits` in turn. Resolves once
 * that's done, with the write possibly still running.
 */
export async function addNote(planning: Planning, ...waits: readonly number[]) {
  let landed = Promise.resolve(true);

  await act(async () => {
    jest.useFakeTimers();
    landed = planning.sendOps([
      { op: "add", item: { id: "n", kind: "note", text: "", x: 0, y: 0 } },
    ]);
    await flush();

    for (const ms of waits) {
      jest.advanceTimersByTime(ms);
      await flush();
    }

    jest.useRealTimers();
  });

  return { landed };
}

/** Settles something the board waits on, inside `act` so its updates render. */
export async function settle(run: () => void) {
  await act(async () => {
    run();
    await flush();
  });
}
