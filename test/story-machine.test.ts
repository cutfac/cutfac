import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { act, createElement, createRef, useImperativeHandle, type ContextType } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import type { BoardPage } from "../web/src/components/editor/creative-page.ts";
import { PlanningContext } from "../web/src/components/editor/planning-context.ts";
import {
  StoryProvider,
  useStoryInteraction,
} from "../web/src/components/editor/story-interaction.tsx";
import { en } from "../web/src/i18n/en.tsx";
import { EditorContext } from "../web/src/lib/editor-context.ts";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import { readSessions, writeSessions } from "../web/src/lib/editor-snapshot.ts";
import type { StorySend } from "../web/src/lib/story-machine.ts";
import { shotOf } from "./adoptionFixtures.ts";
import { editor, episode, saving, snapshot } from "./editorTabsSupport.ts";

const cut = { selected: [1] as const, shotIds: ["door"] };

const color = { ...cut, styleFrames: true } as const;

const [logo, later] = ["references/logo.png", "references/later.png"] as const;

const shot = (id: string) => shotOf(id, 1);

const item = {
  ...episode("story prompts"),
  references: [logo, later].map((path) => ({ path, name: path, dir: false, size: 1, mtime: 1 })),
};

const canvas = { items: [{ kind: "note", id: "note", text: "Red", x: 0, y: 0 }] } as const;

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

const { window, location, document } = globalThis;

const { languages } = navigator;

beforeAll(() => {
  Object.assign(globalThis, {
    window: { HTMLIFrameElement: EventTarget, addEventListener() {} },
    IS_REACT_ACT_ENVIRONMENT: true,
  });
});

afterAll(() => {
  Object.assign(globalThis, { window, location, document });
  Object.assign(navigator, { languages });
  Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
});

async function openBoard(session = new EditorSession()) {
  session.rememberItem(item);

  const container: Pick<Document, "nodeType" | "addEventListener"> = {
    nodeType: 9,
    addEventListener() {},
  };

  // SAFETY: The probe renders no DOM nodes; only React's root event setup needs a container.
  const root = createRoot(container as Document);

  const interaction = createRef<ReturnType<typeof useStoryInteraction>>();

  function Probe() {
    const current = useStoryInteraction();
    useImperativeHandle(interaction, () => current, [current]);

    return null;
  }

  function show(key: string, owner = session, shots = plan.shots) {
    type Planning = NonNullable<ContextType<typeof PlanningContext>>;

    const board: Pick<Planning, "page" | "canvas"> = {
      page: { ...page, key, plan: { ...plan, shots } },
      canvas,
    };

    // SAFETY: StoryProvider consumes only page and canvas from the controller.
    const value = board as Planning;
    const story = createElement(StoryProvider, null, createElement(Probe));

    const planning = createElement(PlanningContext, { key, value }, story);
    root.render(createElement(EditorContext, { value: owner }, planning));
  }

  await act(() => show(page.key));

  return {
    session,
    show,
    hide: () => act(() => root.render(null)),
    shots: (...ids: string[]) => act(() => show(page.key, session, ids.map(shot))),
    context: () => interaction.current!.state.context,
    send: (event: Parameters<StorySend>[0]) => act(() => interaction.current!.dispatch(event)),
    close: () => act(() => root.unmount()),
  };
}

test("clearing a reopened prompt then leaving without deselecting forgets its draft", async () => {
  const board = await openBoard();

  try {
    await board.send({ type: "select", target: cut });
    await board.send({ type: "write", text: "old text" });
    await board.send({ type: "cancel" });
    await board.send({ type: "select", target: cut });
    expect(board.context().text).toBe("old text");
    await board.send({ type: "write", text: "" });
    await act(() => board.show("other"));
    await act(() => board.show(page.key));
    await board.send({ type: "select", target: cut });
    expect(board.context().text).toBe("");
  } finally {
    await board.close();
  }
});

for (const target of [cut, undefined]) {
  test(`an open ${target ? "cut and note" : "note-only"} prompt restores all selected items after reload`, async () => {
    const board = await openBoard();

    try {
      await board.send({ type: "select", target, items: ["note"] });
      await board.send({ type: "write", text: "use this color" });
      const saved = writeSessions("/work", [board.session.snapshot()!]);
      const restored = new EditorSession(undefined, readSessions("/work", saved)[0]);

      restored.rememberItem(item);
      await act(() => board.show("other"));
      await act(() => board.show(page.key, restored));
      expect(board.context().items).toEqual(["note"]);
      expect(board.context().selection).toEqual(target);
      expect(board.context().text).toBe("use this color");
    } finally {
      await board.close();
    }
  });
}

async function requests(session: EditorSession, shots = plan.shots) {
  await import("sonner");
  Object.assign(globalThis, {
    location: { search: "?api=http://cutfac.test" },
    document: { documentElement: {} },
  });
  Object.assign(navigator, { languages: ["en"] });

  const { planningRequests } = await import("../web/src/components/editor/planning-request.ts");
  const { api } = await import("../web/src/api.ts");

  const { revise } = planningRequests({
    page: { ...page, plan: { ...plan, shots } },
    item: { ...item, planning: { ...page.book, canvas } },
    settledOps: async () => true,
    session,
    story: en.story,
    agent: "claude",
    settings: {},
    attachments: session.get("attachments"),
    disabled: false,
    writer: { flush: async () => {} },
    onRun: session.setRun,
  });

  return { post: spyOn(api, "requestEdit"), revise };
}

const updated = { ...item, doc: { ...item.doc, feedback: [{ ...page.feedback, id: "new" }] } };

const receipt = { item: updated, sent: "claude", feedbackId: "new", warnings: [] } as const;

test("a failed send keeps the draft; acceptance replacing the page clears only the sent prompt", async () => {
  const board = await openBoard();
  const { session } = board;
  const { post, revise } = await requests(session);

  const stop = session.subscribe(() => {
    if (session.get("storyPick")?.id !== "new") return;
    stop();
    flushSync(() => board.show("new"));
  });

  post.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(receipt);

  try {
    await board.send({ type: "select", target: color });
    await board.send({ type: "write", text: "keep" });
    await board.send({ type: "select", target: cut });
    await board.send({ type: "write", text: "send" });
    await board.send({ type: "cancel" });
    await board.send({ type: "select", target: cut });
    await board.send({ type: "submit", send: revise });
    expect(board.context().error).toEqual(new Error("Offline"));
    await act(() => board.show("other"));
    await act(() => board.show(page.key));
    expect(board.context().text).toBe("send");

    await board.send({ type: "submit", send: revise });
    expect(session.get("storyPick")?.id).toBe("new");
    expect(session.get("storyRequests").has(page.key)).toBeFalse();
    await act(() => board.show(page.key));
    await board.send({ type: "select", target: cut });
    expect(board.context().text).toBe("");
    await board.send({ type: "select", target: color });
    expect(board.context().text).toBe("keep");
  } finally {
    stop();
    post.mockRestore();
    await board.close();
  }
});

for (const scenario of ["newer cut text", "sent cut", "sent note"]) {
  test(`an acknowledgement after remount respects the current draft: ${scenario}`, async () => {
    const board = await openBoard();
    const { session } = board;
    const { post, revise } = await requests(session);
    const pending = Promise.withResolvers<typeof receipt>();
    const selected = scenario === "sent note" ? { items: ["note"] } : { target: cut };
    post.mockImplementationOnce(() => pending.promise);

    try {
      await board.send({ type: "select", ...selected });
      await board.send({ type: "write", text: "  send A  " });
      await board.send({ type: "submit", send: revise });
      expect(session.get("sending")).toBeTrue();
      await act(() => board.show("other"));
      await act(() => board.show(page.key));

      if (scenario === "newer cut text") await board.send({ type: "write", text: "new A" });
      else await board.send({ type: "select", target: color, items: [] });

      await act(async () => pending.resolve(receipt));
      expect(session.get("sending")).toBeFalse();

      if (scenario === "newer cut text")
        expect(session.get("storyRequests").get(page.key)?.text).toBe("new A");
      else await board.send({ type: "write", text: "more B" });

      await board.send({ type: "select", ...selected });
      const expected = scenario === "newer cut text" ? "new A" : "";

      expect(board.context().text).toBe(expected);
      await act(() => board.show("other"));
      await act(() => board.show(page.key));
      expect(board.context().text).toBe(expected);
    } finally {
      post.mockRestore();
      await board.close();
    }
  });
}

test("losing a cut never attaches its text to the shot now occupying its position", async () => {
  const board = await openBoard();

  try {
    await board.shots("A", "B", "C");
    await board.send({ type: "select", target: { selected: [2] } });
    await board.send({ type: "write", text: "only B" });
    await board.send({ type: "select", target: { selected: [1] } });
    await board.send({ type: "write", text: "only A" });
    await board.shots("B", "C");
    await board.send({ type: "select", target: { selected: [1] } });
    expect(board.context().text).toBe("only B");
    await board.shots("C", "B");
    await board.send({ type: "select", target: { selected: [1] } });
    expect(board.context().text).toBe("");
    await board.shots("A", "C", "B");
    await board.send({ type: "select", target: { selected: [1] } });
    expect(board.context().text).toBe("only A");
  } finally {
    await board.close();
  }
});

test("a lost cut waits through a note and tab visit, moves once and stops on explicit cancel", async () => {
  const board = await openBoard();
  const first = { type: "select", target: { selected: [1] } } as const;

  try {
    await board.shots("A", "B", "C");
    await board.send(first);
    await board.send({ type: "write", text: "continue here" });
    await board.shots("B", "C");
    await board.send({ type: "select", items: ["note"] });
    await board.send({ type: "write", text: "a note" });
    await act(() => board.show("other"));
    await board.shots("B", "C");
    expect(board.context().text).toBe("a note");
    await board.send({ type: "cancel" });
    await board.send(first);
    const carried = board.context().text;
    await board.send({ type: "write", text: "on B" });
    await board.shots("C", "A", "B");
    await board.send(first);
    expect(board.context().text).toBe("");
    await board.send({ type: "select", target: { selected: [2] } });
    const original = board.context().text;
    await board.send({ type: "select", target: { selected: [3] } });
    expect(board.context().text).toBe("on B");
    await board.shots("C", "A");
    await board.send({ type: "cancel" });
    await board.send(first);
    expect([carried, original, board.context().text]).toEqual(["continue here", "", ""]);
  } finally {
    await board.close();
  }
});

for (const scenario of [
  "closed sender",
  "reopened session",
  "reopened snapshot",
  "recreated item",
  "re-attached file",
]) {
  test(`late acceptance cleans only the sender's work: ${scenario}`, async () => {
    const { sessions, written } = saving();
    const first = editor(sessions, item.id);
    const board = await openBoard(first);
    first.set("attachments", [logo]);
    const { post, revise } = await requests(first);
    const pending = Promise.withResolvers<typeof receipt>();
    post.mockImplementationOnce(() => pending.promise);

    try {
      await board.send({ type: "select", target: cut });
      await board.send({ type: "write", text: "sent A" });
      await board.send({ type: "submit", send: revise });
      await board.hide();
      sessions.closeTab(item.id);
      expect(post.mock.calls[0]?.[1].attachments).toEqual([logo]);

      if (scenario === "closed sender") {
        await act(async () => pending.resolve(receipt));
        first.set("message", "late legitimate write");
        const reopened = sessions.open(item.id);
        reopened.rememberItem(item);
        expect([reopened.get("attachments"), reopened.get("message")]).toEqual([
          [],
          "late legitimate write",
        ]);

        return;
      }

      const next = sessions.open(item.id);
      const recreated = scenario === "recreated item";
      next.rememberItem(
        recreated ? { ...item, doc: { ...item.doc, created: "2026-12-20" } } : item,
      );
      sessions.activate(item.id);
      await act(() => board.show(page.key, next, [...plan.shots, shotOf("B", 1)]));

      if (recreated) {
        await board.send({ type: "select", target: cut });
        await board.send({ type: "write", text: "sent A" });
        next.set("attachments", [logo]);
        await act(async () => pending.resolve(receipt));
        expect([board.context().text, next.get("attachments")]).toEqual(["sent A", [logo]]);

        return;
      }

      await board.send({ type: "select", target: { selected: [2] } });
      await board.send({ type: "write", text: "new B" });
      const reattached = scenario === "re-attached file";

      if (reattached) next.set("attachments", []);
      next.set("attachments", [logo, later]);
      next.set("message", "unsent chat");
      next.set("tab", "details");

      if (scenario === "reopened snapshot") {
        await board.hide();
        sessions.closeTab(item.id);
      }

      await act(async () => pending.resolve(receipt));
      const saved = readSessions("/work", written.json)[0]!;

      const texts = saved.storyPromptDrafts?.flatMap(([, drafts]) =>
        drafts.map(([, body]) => body),
      );

      expect([texts, saved.message, saved.tab]).toEqual([["new B"], "unsent chat", "details"]);
      expect(saved.attachments).toEqual(reattached ? [logo, later] : [later]);

      if (scenario === "reopened session") {
        await board.send({ type: "select", target: cut });
        expect(board.context().text).toBe("");
      }
    } finally {
      post.mockRestore();
      await board.close();
    }
  });
}

test("reordered cuts share one restored prompt, but send in the current board order", async () => {
  const old = snapshot(item.id, {
    created: item.doc.created,
    storyPromptDrafts: [
      [
        page.key,
        [
          ['[["B","A"],null,null,null]', "both"],
          ['[["A","B"],null,null,null]', "both"],
        ],
      ],
    ],
  });

  const [restored] = readSessions("/work", writeSessions("/work", [old]));
  const session = new EditorSession(undefined, restored);
  const board = await openBoard(session);
  const { post, revise } = await requests(session, [shotOf("B", 1), shotOf("A", 1)]);
  post.mockResolvedValueOnce(receipt);

  try {
    await board.shots("A", "B");
    await board.send({ type: "select", target: { selected: [1, 2] } });
    await board.send({ type: "cancel" });
    await board.shots("B", "A");
    await board.send({ type: "select", target: { selected: [1, 2] } });
    expect(board.context().text).toBe("both");
    await board.send({ type: "submit", send: revise });
    expect(post.mock.calls[0]?.[1].storyboard?.shotIds).toEqual(["B", "A"]);
    expect(session.draft).toBeFalse();
  } finally {
    post.mockRestore();
    await board.close();
  }
});

test("accepting a restored numeric request leaves no draft at its old position", async () => {
  const old = snapshot(item.id, {
    created: item.doc.created,
    storyRequests: [[page.key, { target: { selected: [1] }, text: "legacy" }]],
  });

  const session = new EditorSession(undefined, old);
  const board = await openBoard(session);
  const { post, revise } = await requests(session);
  post.mockResolvedValueOnce(receipt);

  try {
    expect(board.context().text).toBe("legacy");
    await board.send({ type: "submit", send: revise });
    expect(post.mock.calls[0]?.[1].storyboard?.shotIds).toEqual(["door"]);
    expect(session.draft).toBeFalse();
  } finally {
    post.mockRestore();
    await board.close();
  }
});

test("typing one character past the prompt limit keeps the full draft on reopen", async () => {
  const board = await openBoard();
  const full = "a".repeat(131072);

  try {
    await board.send({ type: "select", target: cut });
    await board.send({ type: "write", text: full });
    await board.send({ type: "write", text: full + "x" });
    const length = board.context().text.length;
    await act(() => board.show("other"));
    await act(() => board.show(page.key));
    expect([length, board.context().text.length]).toEqual([131072, 131072]);
  } finally {
    await board.close();
  }
});
