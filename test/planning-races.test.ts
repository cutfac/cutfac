import { expect, spyOn, test } from "bun:test";

import { act } from "react";

import type { Planning } from "../src/core/planning.ts";
import type { ItemDetail, PlanningResult } from "../web/src/api.ts";
import { selectionDraftKey } from "../web/src/lib/story-machine.ts";
import { shotOf } from "./adoptionFixtures.ts";
import { note } from "./canvasHistorySupport.ts";
import { installFakeWindow } from "./canvasWindowDom.ts";
import { page, savedAt, settle } from "./canvasWindowPlanning.ts";
import { planningEditor } from "./planningStoreSupport.ts";

installFakeWindow();

const cut = { selected: [1] as const, shotIds: ["door"] };

const added = { ...note("added"), rev: 8 };

const changed = { ...note("added", 0, "theirs"), rev: 8 };

for (const scenario of ["shot", "note", "chat", "produce"] as const) {
  test(`a GET changing the ${scenario} content before the first POST keeps the prompt`, async () => {
    const { toast } = await import("sonner");
    const { messages } = await import("../web/src/i18n/index.ts");
    const book = savedAt(8, [added]);
    const editor = await planningEditor(`changed ${scenario}`, book);
    const { session, canvas } = editor;

    const selection = {
      target: scenario === "shot" ? cut : undefined,
      items: scenario === "note" ? ["added"] : [],
    };

    const key = selectionDraftKey(selection.target, selection.items);
    session.rememberPromptDrafts(page.key, new Map([[key, "Warmer"]]));
    const plan = { ...page.plan, shots: [{ ...shotOf("door", 1), visual: "Shut" }] };

    const remote: Planning = {
      ...savedAt(9, [added]),
      drafts: [{ base: page.key, token: "new", value: { kind: "board", plan } }],
    };

    const updates = {
      note: savedAt(9, [changed]),
      shot: remote,
      chat: remote,
      produce: remote,
    };

    const send = {
      chat: () => canvas().chat("Warmer"),
      produce: () => canvas().act("produce", "Warmer"),
      shot: () => canvas().ask("Warmer", selection),
      note: () => canvas().ask("Warmer", selection),
    };

    editor.serve(updates[scenario], "new");
    const read = Promise.withResolvers<ItemDetail>();
    editor.reads.mockReturnValueOnce(read.promise);
    using errors = spyOn(toast, "error").mockReturnValue("");

    using post = spyOn(editor.api, "requestEdit").mockResolvedValue({
      item: editor.disk(),
      sent: "claude",
      feedbackId: "ask",
      warnings: [],
    });

    try {
      await act(async () => {
        editor.store.reload();

        const sent = send[scenario]();

        read.resolve(editor.disk());
        await sent;
      });
      expect(post).not.toHaveBeenCalled();
      expect(errors.mock.calls[0]?.[0]).toBe(messages().creative.selectionChanged);
      expect(session.get("storyPromptDrafts").get(page.key)?.get(key)).toBe("Warmer");
    } finally {
      await editor.close();
    }
  });
}

test("a locally refused canvas change shows the board conflict in Korean", async () => {
  const { toast } = await import("sonner");
  const { currentLocale, setLocale } = await import("../web/src/i18n/index.ts");
  const editor = await planningEditor("local conflict language", savedAt(8, [added]));
  const previous = currentLocale();
  const commit = editor.canvas().commitCanvas;
  using errors = spyOn(toast, "error").mockReturnValue("");

  try {
    editor.serve(savedAt(9, [changed]), "changed");
    await editor.reload();
    await act(async () => setLocale("ko"));
    await act(() => commit([{ op: "move", id: added.id, x: 100, y: 0 }]));
    expect(errors.mock.calls.map(([message]) => message)).toEqual([
      "캔버스에서 이 항목이 바뀌었어요.",
    ]);
  } finally {
    await act(async () => setLocale(previous));
    await editor.close();
  }
});

test("a planning conflict from the server shows in Korean", async () => {
  const { toast } = await import("sonner");
  const { currentLocale, setLocale } = await import("../web/src/i18n/index.ts");
  const { errorText } = await import("../web/src/lib/notify.ts");
  const editor = await planningEditor("server conflict language", savedAt(8, [added]));
  const previous = currentLocale();
  using errors = spyOn(toast, "error").mockReturnValue("");

  const fetched = spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json(
      {
        error: "The plan changed elsewhere. Open the latest version or save your edits separately.",
      },
      { status: 409 },
    ),
  );

  try {
    await act(async () => setLocale("ko"));
    await act(() => editor.canvas().select("discard", page.key, "A"));
    expect(errors.mock.calls.map(([message]) => message)).toEqual([
      "다른 곳에서 기획이 바뀌었어요. 최신 버전을 열거나 내 수정을 새 버전으로 보관해 주세요.",
    ]);
    expect(errorText("Another process kept this item busy for 10 s. Try again.")).toBe(
      "다른 프로세스가 이 항목을 10초 동안 쓰고 있어요. 다시 시도해 주세요.",
    );
  } finally {
    fetched.mockRestore();
    await act(async () => setLocale(previous));
    await editor.close();
  }
});

test("agent Undo cannot overwrite a different note restored under the same rev and record", async () => {
  const { undoAgentCanvas } = await import("../web/src/components/editor/canvas-ops.ts");
  const { StaleWrite } = await import("../web/src/lib/item-store.ts");

  const book = {
    ...savedAt(8, [added]),
    canvasChanges: [
      {
        feedback: "ask",
        revision: 8,
        at: "now",
        ops: [],
        skipped: [],
        entries: [{ id: added.id, change: "added", index: 0 }],
      },
    ],
  } as const;

  const editor = await planningEditor("agent undo restore", book);
  const seen = editor.disk();
  editor.serve({ ...book, canvas: { items: [changed] } }, "restore");

  using save = spyOn(editor.api, "changePlanning").mockResolvedValue({
    planning: savedAt(9),
    revision: "removed",
  });

  try {
    await editor.reload();
    await act(async () => {
      await expect(undoAgentCanvas(seen, "ask")).rejects.toBeInstanceOf(StaleWrite);
    });
    expect(save).not.toHaveBeenCalled();
  } finally {
    await editor.close();
  }
});

test("a legacy selection by cut number cannot silently target a replacement at that position", async () => {
  const { toast } = await import("sonner");
  const editor = await planningEditor("replace cut", savedAt(8, [added]));
  const target = { selected: [1] as const };
  const key = selectionDraftKey(target, ["added"]);
  editor.session.rememberPromptDrafts(page.key, new Map([[key, "Warmer"]]));
  const revise = editor.canvas().revise;
  const plan = { ...page.plan, shots: [shotOf("window", 1)] };
  editor.serve(
    {
      ...savedAt(9, [added]),
      drafts: [{ base: page.key, token: "new", value: { kind: "board", plan } }],
    },
    "new",
  );
  using errors = spyOn(toast, "error").mockReturnValue("");

  using post = spyOn(editor.api, "requestEdit").mockResolvedValue({
    item: editor.disk(),
    sent: "claude",
    feedbackId: "ask",
    warnings: [],
  });

  try {
    await editor.reload();
    await act(() => revise("Warmer", target, ["added"]));
    expect(post).not.toHaveBeenCalled();
    expect(editor.session.get("storyPromptDrafts").get(page.key)?.get(key)).toBe("Warmer");
    expect(errors).toHaveBeenCalledTimes(1);
  } finally {
    await editor.close();
  }
});

test("a drag whose content survived a restore uses the new guard even before the first send", async () => {
  const editor = await planningEditor("drag through restore", savedAt(8, [added]));
  const commit = editor.canvas().commitCanvas;
  editor.serve(savedAt(2, [{ ...added, rev: 2 }]), "restore");

  using save = spyOn(editor.api, "changePlanning").mockResolvedValue({
    planning: savedAt(3, [{ ...added, x: 20, rev: 3 }]),
    revision: "drag",
  });

  try {
    await editor.reload();
    await act(() => commit([{ op: "move", id: added.id, expected: { rev: 8 }, x: 20, y: 0 }]));
    expect(save.mock.calls[0]?.[1]).toMatchObject({ ops: [{ expected: { rev: 2 } }] });
    expect(editor.canvas().history.canUndo).toBeTrue();
  } finally {
    await editor.close();
  }
});

for (const scenario of ["older GET", "saved", "restored", "restoring"] as const) {
  test(`a mixed request across a tab switch keeps exactly its saved note: ${scenario}`, async () => {
    const { toast } = await import("sonner");
    const editor = await planningEditor(`pending note ${scenario}`, savedAt(7));
    const { api, store, session, canvas, serve } = editor;
    const key = selectionDraftKey(cut, ["added"]);
    session.rememberPromptDrafts(page.key, new Map([[key, "Warmer"]]));
    const answer = Promise.withResolvers<PlanningResult>();
    const get = Promise.withResolvers<ItemDetail>();
    using errors = spyOn(toast, "error").mockReturnValue("");
    using save = spyOn(api, "changePlanning").mockReturnValue(answer.promise);

    using post = spyOn(api, "requestEdit").mockImplementation(async () => ({
      item: editor.disk(),
      sent: "claude",
      feedbackId: "ask",
      warnings: [],
    }));

    let sent = Promise.resolve(false);
    const old = editor.disk();

    try {
      if (scenario === "older GET") {
        editor.reads.mockReturnValueOnce(get.promise);
        act(() => store.reload());
      }

      act(() => {
        void canvas().sendOps([{ op: "add", item: note("added") }]);
        sent = canvas().revise("Warmer", cut, ["added"]);
      });
      await settle();
      expect(save).toHaveBeenCalledTimes(1);

      if (scenario === "older GET") await act(async () => get.resolve(old));
      await editor.remount();
      const saved = serve(savedAt(8, [added]), "eight");
      const restored = scenario === "restored" || scenario === "restoring";

      if (restored) serve(savedAt(2), "two");

      if (scenario === "restoring") {
        editor.reads.mockReturnValueOnce(get.promise);
        act(() => store.reload());
      }

      if (scenario === "restored") await editor.reload();

      await act(async () => answer.resolve(saved));

      if (scenario === "restoring") {
        expect(post).not.toHaveBeenCalled();
        await act(async () => get.resolve(editor.disk()));
      }

      await settle();

      if (restored) {
        expect(post).not.toHaveBeenCalled();
        expect(await sent).toBeFalse();
        expect(session.get("storyPromptDrafts").get(page.key)?.get(key)).toBe("Warmer");
        expect(errors).toHaveBeenCalledTimes(1);
        expect(canvas().history.canUndo).toBeFalse();
      } else {
        expect(post.mock.calls[0]?.[1]).toMatchObject({
          storyboard: { shotIds: ["door"] },
          canvas: { selected: ["added"] },
          ifMatch: { planning: "eight" },
        });
        expect(await sent).toBeTrue();
      }
    } finally {
      await editor.close();
    }
  });
}

for (const revision of [0, 2, 8]) {
  test(`canvas reload and settledBook follow a restored book at counter ${revision}`, async () => {
    const editor = await planningEditor(`reload counter ${revision}`, savedAt(8, [added]));

    try {
      editor.serve(savedAt(revision, [changed]), "restore");
      await act(() => editor.canvas().reload());
      expect((await editor.canvas().settledBook()).canvas?.items).toEqual([changed]);
      expect(editor.canvas().canvas.items).toEqual([changed]);
    } finally {
      await editor.close();
    }
  });
}

for (const conflict of [true, false]) {
  test(`a stale edit ${conflict ? "refuses a changed note even at equal rev" : "re-guards the same note and keeps undo"}`, async () => {
    const { StaleRevisionError } = await import("../web/src/api/client.ts");
    const { toast } = await import("sonner");
    const editor = await planningEditor(`canvas stale ${conflict}`, savedAt(8, [added]));
    const other = note("other");
    editor.serve(savedAt(2, [conflict ? changed : { ...added, rev: 2 }, other]), "fresh");
    using errors = spyOn(toast, "error").mockReturnValue("");

    using save = spyOn(editor.api, "changePlanning")
      .mockRejectedValueOnce(
        new StaleRevisionError({ part: "planning", message: "stale", current: "fresh" }),
      )
      .mockResolvedValueOnce({
        planning: savedAt(3, [note("added", 0, "mine"), other]),
        revision: "written",
      });

    try {
      const ok = await act(() =>
        editor.canvas().sendOps([{ op: "write", id: "added", text: "mine" }]),
      );

      if (conflict) {
        expect(save).toHaveBeenCalledTimes(1);
        expect(errors).toHaveBeenCalledTimes(1);
        expect(editor.canvas().canvas.items[0]).toEqual(changed);
        expect(ok).toBeFalse();
      } else {
        expect(save).toHaveBeenCalledTimes(2);
        expect(save.mock.calls[1]?.[1]).toMatchObject({ ops: [{ expected: { rev: 2 } }] });
        expect(save.mock.calls[1]?.[3]?.planning).toBe("fresh");
        expect(editor.canvas().history.canUndo).toBeTrue();
        expect(ok).toBeTrue();
      }
    } finally {
      await editor.close();
    }
  });
}

for (const conflict of [true, false]) {
  test(`a stale note request ${conflict ? "keeps the prompt when its text changed" : "retries the same request key after an unrelated change"}`, async () => {
    const { StaleRevisionError } = await import("../web/src/api/client.ts");
    const { toast } = await import("sonner");
    const editor = await planningEditor(`request stale ${conflict}`, savedAt(8, [added]));
    const key = selectionDraftKey(undefined, ["added"]);
    editor.session.rememberPromptDrafts(page.key, new Map([[key, "Warmer"]]));
    editor.serve(savedAt(9, [conflict ? changed : added, note("other")]), "nine");
    using errors = spyOn(toast, "error").mockReturnValue("");

    using post = spyOn(editor.api, "requestEdit")
      .mockRejectedValueOnce(
        new StaleRevisionError({ part: "planning", message: "stale", current: "nine" }),
      )
      .mockResolvedValueOnce({
        item: editor.disk(),
        sent: "claude",
        feedbackId: "ask",
        warnings: [],
      });

    try {
      const ok = await act(() => editor.canvas().revise("Warmer", undefined, ["added"]));

      if (conflict) {
        expect(ok).toBeFalse();
        expect(post).toHaveBeenCalledTimes(1);
        expect(errors).toHaveBeenCalledTimes(1);
        expect(editor.session.get("storyPromptDrafts").get(page.key)?.get(key)).toBe("Warmer");
      } else {
        expect(ok).toBeTrue();
        expect(post.mock.calls[1]?.[1]).toMatchObject({
          requestKey: post.mock.calls[0]?.[1].requestKey,
          ifMatch: { planning: "nine" },
        });
      }
    } finally {
      await editor.close();
    }
  });
}
