import { expect, jest, spyOn, test } from "bun:test";

import { act } from "react";

import type { Planning } from "../src/core/planning.ts";
import type { ItemDetail, PlanningResult } from "../web/src/api.ts";
import { CANVAS_WRITE_TIMEOUT_MS } from "../web/src/components/editor/canvas-transactions.ts";
import { selectionDraftKey } from "../web/src/lib/story-machine.ts";
import { note } from "./canvasHistorySupport.ts";
import { flush as flushPromises } from "./canvasReloadSupport.ts";
import { installFakeWindow } from "./canvasWindowDom.ts";
import { fakeServer } from "./canvasWindowFilmRow.ts";
import { page, savedAt, settle, version } from "./canvasWindowPlanning.ts";
import { planningEditor } from "./planningStoreSupport.ts";

installFakeWindow();

const draft = (title: string) => ({ kind: "board" as const, plan: { ...page.plan, title } });

const saved = (title: string): PlanningResult => ({
  planning: { ...savedAt(2), drafts: [{ base: "v1", token: title, value: draft(title) }] },
  revision: title,
});

for (const operation of ["draft", "request"]) {
  test(`a hung planning ${operation} times out, keeps the draft and releases the lane for a canvas save`, async () => {
    const editor = await planningEditor(`hung ${operation}`, savedAt(1));
    const { session, canvas } = editor;
    const cut = { selected: [1] as const, shotIds: ["door"] };
    const key = selectionDraftKey(cut, []);
    const held = Promise.withResolvers<Response>();
    const added = note("new");
    const result = { planning: savedAt(2, [added]), revision: "added" };
    const receipt = { item: editor.disk(), sent: "claude", feedbackId: "ask", warnings: [] };

    using network = spyOn(globalThis, "fetch")
      .mockReturnValueOnce(held.promise)
      .mockResolvedValueOnce(Response.json(result))
      .mockResolvedValueOnce(Response.json(receipt));

    let failure: unknown;

    try {
      jest.useFakeTimers();
      await act(async () => {
        if (operation === "request")
          session.rememberPromptDrafts(page.key, new Map([[key, "Warmer"]]));
        else canvas().change(draft("Warmer"));

        const pending =
          operation === "request" ? canvas().revise("Warmer", cut) : canvas().writer.flush();

        void pending.catch((error) => {
          failure = error;
        });
        await flushPromises();
      });
      expect(network).toHaveBeenCalledTimes(1);
      await act(async () => {
        jest.advanceTimersByTime(CANVAS_WRITE_TIMEOUT_MS);
        await flushPromises();
      });
      expect(failure).toBeInstanceOf(Error);
      expect(String(failure)).toMatch(/timed out/i);
      expect(network.mock.calls[0]?.[1]?.signal?.aborted).toBeTrue();
      expect(session.get("sending")).toBeFalse();

      if (operation === "request")
        expect(session.get("storyPromptDrafts").get(page.key)?.get(key)).toBe("Warmer");
      else expect(session.get("storyDrafts").get(page.key)?.title).toBe("Warmer");

      editor.serve(result.planning, result.revision);
      expect(await act(() => canvas().sendOps([{ op: "add", item: added }]))).toBeTrue();
      expect(editor.store.data?.revisions.planning).toBe("added");

      if (operation === "request") {
        expect(await act(() => canvas().revise("Warmer", cut))).toBeTrue();
        const body = (index: number) => JSON.parse(String(network.mock.calls[index]?.[1]?.body));
        expect(body(0).requestKey).toBeString();
        expect(body(2).requestKey).toBe(body(0).requestKey);
      } else await act(() => canvas().writer.refresh());

      await act(async () =>
        held.resolve(Response.json(operation === "request" ? receipt : saved("Warmer"))),
      );
      expect(editor.store.data?.revisions.planning).toBe("added");
    } finally {
      jest.useRealTimers();
      await editor.close();
    }
  });
}

test("a draft save across remount hands its token to the next edit without clearing it", async () => {
  const editor = await planningEditor("draft remount", savedAt(1));
  const first = Promise.withResolvers<PlanningResult>();
  const second = Promise.withResolvers<PlanningResult>();

  using save = spyOn(editor.api, "changePlanning")
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);

  const { canvas, session } = editor;

  try {
    act(() => {
      canvas().change(draft("first"));
      void canvas().writer.flush();
    });
    await settle();
    await editor.remount();
    act(() => {
      canvas().change(draft("second"));
      void canvas().writer.flush();
    });
    await settle();
    const concurrent = save.mock.calls.length;
    editor.serve(saved("first").planning, "first");
    await act(async () => first.resolve(saved("first")));
    await settle();
    expect(session.get("storyDrafts").get(page.key)?.title).toBe("second");
    expect([concurrent, save.mock.calls[1]?.[1]]).toMatchObject([
      1,
      { kind: "draft", expected: "first", value: draft("second") },
    ]);
    await act(async () => second.resolve(saved("second")));
    await settle();
    expect(session.get("storyDrafts").has(page.key)).toBeFalse();
  } finally {
    second.resolve(saved("second"));
    await editor.close();
  }
});

test("reloading a draft cannot clear edits typed while the reload was in flight", async () => {
  const editor = await planningEditor("draft reload", savedAt(1));
  const read = Promise.withResolvers<ItemDetail>();
  editor.reads.mockReturnValueOnce(read.promise);
  using save = spyOn(editor.api, "changePlanning").mockResolvedValue(saved("new"));

  try {
    await act(async () => {
      const reload = editor.canvas().writer.refresh();
      editor.canvas().change(draft("new"));
      read.resolve(editor.disk());
      await reload;
    });
    expect(editor.session.get("storyDrafts").get(page.key)?.title).toBe("new");
    await act(() => editor.canvas().writer.flush());
    expect(save.mock.calls[0]?.[1]).toMatchObject({ value: draft("new") });
  } finally {
    await editor.close();
  }
});

test("checkpoint uses the draft token saved by its own flush", async () => {
  const editor = await planningEditor("draft checkpoint", savedAt(1));

  using save = spyOn(editor.api, "changePlanning")
    .mockResolvedValueOnce(saved("typed"))
    .mockResolvedValueOnce({
      planning: { ...savedAt(3), current: "typed", versions: [version("typed")] },
      revision: "checkpoint",
    });

  try {
    await act(async () => {
      editor.canvas().change(draft("typed"));
      await editor.canvas().select("checkpoint");
    });
    expect(save.mock.calls[1]?.[1]).toMatchObject({ kind: "checkpoint", expected: "typed" });
  } finally {
    await editor.close();
  }
});

for (const kind of ["discard", "select"] as const) {
  test(`${kind} keeps the precondition shown before a pending reload`, async () => {
    const versions = ["v1", "v2", "v3"].map((id) => version(id));
    const editor = await planningEditor(`pending ${kind}`, { ...saved("A").planning, versions });
    const read = Promise.withResolvers<ItemDetail>();
    editor.reads.mockReturnValueOnce(read.promise);
    const next = { ...saved("B").planning, versions, current: "v2" };
    editor.serve(next, "remote");

    using save = spyOn(editor.api, "changePlanning").mockImplementation(async (_, change) => {
      if (change.kind === "discard" && change.expected === "B")
        return editor.serve({ ...next, drafts: [] }, "discarded");

      if (change.kind === "select" && change.expected === "v2")
        return editor.serve({ ...next, current: change.base }, "selected");
      throw new Error("Conflict");
    });

    try {
      await act(async () => {
        editor.store.reload();
        const action = editor.canvas().select(kind, kind === "discard" ? "v1" : "v3");
        await flushPromises();
        read.resolve(editor.disk());
        await action;
      });
      expect(save.mock.calls[0]?.[1]).toMatchObject({
        kind,
        expected: kind === "discard" ? "A" : "v1",
      });
      expect(editor.disk().planning).toEqual(next);
    } finally {
      await editor.close();
    }
  });
}

test("discarding the draft a dialog asked about leaves a newer one alone", async () => {
  const editor = await planningEditor("pinned discard", saved("A").planning);
  const next = saved("B").planning;

  using save = spyOn(editor.api, "changePlanning").mockImplementation(async (_, change) => {
    if (change.kind === "discard" && change.expected === "B")
      return editor.serve({ ...next, drafts: [] }, "discarded");
    throw new Error("Conflict");
  });

  try {
    editor.serve(next, "remote");
    await editor.reload();
    expect(editor.canvas().page.saved?.token).toBe("B");
    await act(() => editor.canvas().select("discard", page.key, "A"));
    expect(save.mock.calls[0]?.[1]).toMatchObject({ kind: "discard", expected: "A" });
    expect(editor.disk().planning?.drafts).toEqual(next.drafts);
  } finally {
    await editor.close();
  }
});

const source = { id: "source", kind: "row", version: "v1", x: 0, y: 0 } as const;

const low = { ...note("low"), y: 600 };

const moved = { ...low, x: 1300, rev: 2 };

for (const scenario of ["before", "during", "stale"] as const) {
  test(`New row leaves a note moved ${scenario === "stale" ? "by another writer" : `${scenario} the save`} at (1300,600)`, async () => {
    const film = await import("../web/src/api/film-row.ts");
    const { StaleRevisionError } = await import("../web/src/api/client.ts");
    const server = fakeServer(() => undefined);
    const editor = await planningEditor(`new row ${scenario}`, savedAt(1, [source, low]), true);
    const { canvas, serve, disk } = editor;
    const answer = Promise.withResolvers<PlanningResult>();
    const sent: string[] = [];

    using save = spyOn(editor.api, "changePlanning").mockImplementation(
      async (_, change, _signal, match) => {
        sent.push(`${change.kind}:${match?.planning}`);

        if (change.kind === "canvas") return answer.promise;

        return serve({ ...disk().planning!, drafts: saved("draft").planning.drafts }, "draft");
      },
    );

    using derive = spyOn(film, "deriveFilmRow").mockImplementation(async (_, input) => {
      sent.push(`row:${input.ifMatch?.planning}`);

      if (scenario === "stale" && input.ifMatch?.planning === "plan") {
        serve(savedAt(2, [source, moved]), "moved");
        throw new StaleRevisionError({ part: "planning", current: "moved", message: "stale" });
      }

      const current = disk().planning!;

      const items = current.canvas!.items.map((item) => ({
        ...item,
        ...input.moves?.find((move) => move.id === item.id),
      }));

      const book: Planning = {
        ...current,
        versions: [...current.versions, version("film")],
        canvas: { items: [...items, { ...input.row, kind: "row", version: "film" }] },
      };

      return serve(book, "row");
    });

    const video = editor.row();

    try {
      let move = Promise.resolve(true);

      if (scenario !== "stale") {
        act(() => {
          move = canvas().commitCanvas([{ op: "move", id: "low", x: 1300, y: 600 }]);
        });
        await settle();
      }

      const finish = () => answer.resolve(serve(savedAt(2, [source, moved]), "moved"));

      if (scenario === "before") {
        await act(async () => {
          finish();
          await move;
        });
      }

      let row = Promise.resolve();
      let flush: Promise<string | null | undefined> = Promise.resolve(undefined);
      act(() => {
        if (scenario === "during") {
          canvas().change(draft("draft"));
          flush = canvas().writer.flush();
        }

        row = video.deriveRow();
      });
      await settle();
      await act(async () => {
        if (scenario === "during") finish();
        await Promise.all([row, move, flush]);
      });

      if (scenario === "during") {
        expect(save).toHaveBeenCalledTimes(2);
        expect(sent).toEqual(["canvas:plan", "draft:moved", "row:draft"]);
        expect(disk().planning?.drafts).toHaveLength(1);
      }

      if (scenario === "stale") {
        expect(save).not.toHaveBeenCalled();
        expect(sent).toEqual(["row:plan", "row:moved"]);
        expect(derive.mock.calls[1]?.[1].row.id).toBe(derive.mock.calls[0]?.[1].row.id);
      }

      expect(disk().planning?.canvas?.items.find(({ id }) => id === "low")).toMatchObject({
        x: 1300,
        y: 600,
      });
      expect(editor.session.get("storyPick")?.version).toBe("film");
    } finally {
      server.mockRestore();
      await editor.close();
    }
  });
}
