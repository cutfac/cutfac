import { expect, spyOn, test } from "bun:test";

import { act } from "react";

import type { Feedback } from "../web/src/api.ts";
import { note } from "./canvasHistorySupport.ts";
import { board, installFakeWindow } from "./canvasWindowDom.ts";
import { savedCanvas } from "./canvasWindowEditor.ts";
import {
  accepted,
  acceptedAsk,
  at,
  book,
  canvasWindow,
  itemWith,
  page,
  production,
  request,
  requests,
  savedAt,
  settle,
  version,
} from "./canvasWindowPlanning.ts";

installFakeWindow();

test("a canvas window keeps the request it opened on when the editor sends a video request, and its result still lands there", async () => {
  const waiting = itemWith([request]);
  const { show, latest, popup, unmount } = await canvasWindow(waiting);
  const edit: Feedback = { id: "edit", at, author: "user", status: "open", body: "Brighten" };

  try {
    await show(itemWith([request, edit]));
    expect(popup().closed).toBe(false);
    expect(latest().canvasPage?.feedback?.id).toBe("plan");

    await show(itemWith([request, edit], book("v1", [version("v1")])));
    expect(latest().canvasPage?.version?.id).toBe("v1");
  } finally {
    await unmount();
  }
});

test("a canvas window keeps the version it opened on when a production is sent", async () => {
  const resolved: Feedback = { ...request, status: "resolved" };
  const planning = book("v1", [version("v1")]);
  const { show, latest, popup, unmount } = await canvasWindow(itemWith([resolved], planning));

  try {
    await show(itemWith([resolved, production("v1")], planning));
    expect(popup().closed).toBe(false);
    expect(latest().canvasPage?.version?.id).toBe("v1");
  } finally {
    await unmount();
  }
});

const shown = { id: "plan", index: 0, version: "v1" };

test("a production from a draft beside the editor follows the version the draft was saved as", async () => {
  const { session, unmount } = await board(itemWith([page.feedback], page.book));
  const { post, make } = await requests(session, { isDetached: () => true });

  try {
    session.set("storyPick", shown);
    post.mockResolvedValueOnce(accepted("draft"));
    expect(await make()).toBe(true);
    expect(session.get("storyPick")).toEqual({ id: "plan", index: 0, version: "draft" });

    session.set("storyPick", shown);
    post.mockResolvedValueOnce(accepted("v1"));
    expect(await make()).toBe(true);
    expect(session.get("storyPick")).toBe(shown);
  } finally {
    post.mockRestore();
    await unmount();
  }
});

test("a production goes by where the canvas is once it is accepted, and keeps a page picked meanwhile", async () => {
  const { session, unmount } = await board(itemWith([page.feedback], page.book));
  let beside = false;
  const { post, make } = await requests(session, { isDetached: () => beside });

  const meanwhile = (detached: boolean, move?: () => void) => async () => {
    beside = detached;
    move?.();

    return accepted("draft");
  };

  try {
    session.set("storyPick", shown);
    post.mockImplementationOnce(meanwhile(false));
    await make();
    expect(session.get("storyPick")).toBeNull();

    beside = true;
    const other = { id: "other", index: 0, version: "v9" };
    session.set("storyPick", shown);
    post.mockImplementationOnce(meanwhile(true, () => session.set("storyPick", other)));
    await make();
    expect(session.get("storyPick")).toBe(other);
  } finally {
    post.mockRestore();
    await unmount();
  }
});

const asks = [
  ["note", undefined],
  ["note and cut", { selected: [1] }],
] as const;

type Target = (typeof asks)[number][1];

interface Posted {
  readonly name: string;
  readonly notes?: readonly string[];
  readonly cut: boolean;
}

/** What a note request posts alone and with a cut, sent by `ask` for each. */
async function postedBy(ask: (name: string, target: Target) => Promise<void>) {
  const { api } = await import("../web/src/api.ts");
  const posted: Posted[] = [];

  for (const [name, target] of asks) {
    const post = spyOn(api, "requestEdit").mockResolvedValue(acceptedAsk("asked", "Warmer"));

    try {
      await ask(name, target);

      for (const [, input] of post.mock.calls) {
        const notes = input.canvas?.selected;
        posted.push({ name, ...(notes && { notes }), cut: input.storyboard !== undefined });
      }
    } finally {
      post.mockRestore();
    }
  }

  return posted;
}

/** Both requests asking about the note `id`, the second with its cut. */
const askedAbout = (id: string): Posted[] => [
  { name: "note", notes: [id], cut: false },
  { name: "note and cut", notes: [id], cut: true },
];

const kept = note("kept");

const fresh = note("fresh");

/** A request about `kept` after a canvas save at revision 9 and a restore to `revision` with it. */
const afterRestore = (revision: number) =>
  postedBy(async (name, target) => {
    const start = {
      ...itemWith([page.feedback], savedAt(8)),
      id: `restored to ${revision} ${name}`,
    };

    const saved = await savedCanvas(start, savedAt(9, [{ ...fresh, rev: 9 }]));

    try {
      await saved.add(fresh);
      saved.serve({ ...start, planning: savedAt(revision, [kept]) });
      await act(() => saved.latest().reload());
      await settle();
      expect(saved.latest().shown?.planning?.revision).toBe(revision);
      await act(() => saved.canvas().revise("Warmer", target, ["kept"]));
    } finally {
      await saved.unmount();
    }
  });

test("a request about a note restored after a canvas save asks about it, alone or with a cut", async () => {
  expect(await afterRestore(2)).toEqual(askedAbout("kept"));
});

test("a request about a note restored at the canvas save's own revision asks about the restored note", async () => {
  expect(await afterRestore(9)).toEqual(askedAbout("kept"));
});
