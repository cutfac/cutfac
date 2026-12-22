import { expect, spyOn, test } from "bun:test";

import { act, createElement } from "react";

import { itemNotFoundMessage } from "../src/core/errors.ts";
import type { ItemDetail } from "../web/src/api.ts";
import { request as videoRequest } from "./boardRequests.ts";
import { installFakeWindow } from "./canvasWindowDom.ts";
import { heldFilmRow, live, replanned } from "./canvasWindowFilmRow.ts";
import {
  book,
  editors,
  itemWith,
  page,
  receiptFor,
  request,
  requests,
  sending,
  settle,
  version,
  type Receipt,
} from "./canvasWindowPlanning.ts";

installFakeWindow();

const item = itemWith([page.feedback], page.book);

type Requests = Awaited<ReturnType<typeof requests>>;

type Editor = Awaited<ReturnType<typeof editors>>;

async function missing({ read, latest }: Editor) {
  read.mockRejectedValueOnce(new Error(itemNotFoundMessage(item.id)));
  await act(() => latest().reload());
  expect(latest().shown).toBeUndefined();
}

test("a missing read keeps the popup until the page is gone or the editor unmounts", async () => {
  const editor = await editors(item);
  const { latest, popup, serve, away, unmount } = editor;

  try {
    await act(() => latest().detach.open());
    await missing(editor);
    expect(popup().closed).toBe(false);
    await act(() => latest().reload());
    expect(latest().canvasPage?.key).toBe(page.key);
    serve(itemWith([videoRequest("edit", 1, { status: "resolved" })]));
    await act(() => latest().reload());
    expect(popup().closed).toBe(true);

    serve(item);
    await act(() => latest().reload());
    await act(() => latest().detach.open());
    await missing(editor);
    expect(popup().closed).toBe(false);
    await away();
    expect(popup().closed).toBe(true);
  } finally {
    await unmount();
  }
});

async function replaceAndHide(editor: Editor, field: "sending" | "uploading") {
  editor.serve({ ...item, doc: { ...item.doc, created: "2026-12-02" } });
  await act(() => editor.latest().reload());
  await act(() => {
    if (field === "sending") editor.session.set("sending", true);
    else editor.session.set("uploading", 1);
  });
  await missing(editor);
}

test.each(["same", "replacement"])(
  "a planning request only releases its own sending flag (%s owner)",
  async (owner) => {
    const editor = await editors(item);
    const { session, latest, unmount } = editor;
    const sent = await requests(session);

    try {
      const answer = await sending(sent.post, () => sent.chat("Warmer"));
      expect(session.get("sending")).toBe(true);

      if (owner === "replacement") await replaceAndHide(editor, "sending");
      else {
        await missing(editor);
        await act(() => latest().reload());
      }

      await answer(receiptFor(sent.post, "chat"));
      expect(session.get("sending")).toBe(owner === "replacement");
    } finally {
      sent.post.mockRestore();
      await unmount();
    }
  },
);

test("a planning version action releases sending after the same item returns", async () => {
  const { planningVersions } = await import("../web/src/components/editor/planning-versions.ts");
  const editor = await editors(item);
  const { session, latest, unmount } = editor;
  const gate = Promise.withResolvers<undefined>();

  const versions = planningVersions({
    session,
    item,
    page,
    writer: { generation: () => 0, clear: () => {}, flush: () => gate.promise },
  });

  try {
    let done: Promise<void>;
    await act(() => {
      done = versions.select("checkpoint");
    });
    expect(session.get("sending")).toBe(true);
    await missing(editor);
    await act(() => latest().reload());
    gate.resolve(undefined);
    await act(() => done);
    expect(session.get("sending")).toBe(false);
  } finally {
    await unmount();
  }
});

test.each(["same", "replacement"])(
  "a reference upload only releases its own busy count (%s owner)",
  async (owner) => {
    const { api } = await import("../web/src/api.ts");
    const { useAttachments } = await import("../web/src/components/editor/attachments.tsx");
    const reply = Promise.withResolvers<Awaited<ReturnType<typeof api.uploadReferences>>>();
    using upload = spyOn(api, "uploadReferences");
    upload.mockReturnValueOnce(reply.promise);
    const files: Array<ReturnType<typeof useAttachments>> = [];

    function Probe() {
      files.push(useAttachments(item.id));

      return null;
    }

    const editor = await editors(item, () => createElement(Probe));
    const { session, latest, unmount } = editor;

    try {
      await act(() => files.at(-1)!.add([{ file: new File(["a"], "a.txt"), path: "a.txt" }]));
      expect(session.get("uploading")).toBe(1);

      if (owner === "replacement") await replaceAndHide(editor, "uploading");
      else {
        await missing(editor);
        await act(() => latest().reload());
      }

      await act(async () => reply.resolve({ item, added: ["references/a.txt"] }));
      expect(session.get("uploading")).toBe(owner === "replacement" ? 1 : 0);
    } finally {
      await unmount();
    }
  },
);

const sends: ReadonlyArray<readonly [string, (sent: Requests) => Promise<boolean>]> = [
  ["chat", (sent) => sent.chat("Warmer")],
  ["note", (sent) => sent.revise("Warmer", undefined, ["note"])],
  ["revision", (sent) => sent.revise("Warmer", { selected: [1] })],
];

test("a planning request answered after a tab switch lands in the canvas window opened since", async () => {
  for (const [id, send] of sends) {
    const { session, open, away, latest, popup, serve, unmount } = await editors(item);
    const first = latest();

    const sent = await requests(session, {
      isDetached: first.detach.isDetached,
    });

    try {
      const answer = await sending(sent.post, () => send(sent));
      await away();
      await open("again");
      await act(() => latest().detach.open());
      const receipt = receiptFor(sent.post, id);
      serve(receipt.item);
      await answer(receipt);
      await settle();
      expect({ id, closed: popup().closed }).toEqual({ id, closed: false });
      expect(latest().canvasPage?.feedback?.id).toBe(id === "revision" ? id : "plan");
    } finally {
      sent.post.mockRestore();
      await unmount();
    }
  }
});

/** The video renamed, with its planning book saved once more, as a refresh brings it. */
const renamed: ItemDetail = {
  ...item,
  doc: { ...item.doc, title: "Renamed" },
  planning: { ...page.book, revision: 2 },
};

const newer = { doc: { title: "Renamed" }, planning: { revision: 2 } };

test("a skipped revision receipt waits for a read that actually contains its page, even in the same editor", async () => {
  const { session, latest, popup, serve, read, hold, unmount } = await editors(item);
  await act(() => latest().detach.open());
  const sent = await requests(session, { isDetached: latest().detach.isDetached });
  const reply = Promise.withResolvers<Receipt>();
  sent.post.mockReturnValueOnce(reply.promise);
  let done: Promise<boolean>;

  try {
    await act(async () => {
      done = sent.revise("Warmer", { selected: [1] });
    });
    const receipt = receiptFor(sent.post, "revision");
    serve(renamed);
    await act(() => latest().reload());
    read.mockResolvedValueOnce(renamed);
    const release = hold();
    await act(async () => reply.resolve(receipt));
    const before = { picked: session.get("storyPick")?.id, closed: popup().closed };
    serve({ ...renamed, doc: { ...renamed.doc, feedback: receipt.item.doc.feedback } });
    await release();
    await act(() => done);
    expect(before).toEqual({ picked: "plan", closed: false });
    expect(latest().canvasPage?.feedback?.id).toBe("revision");
    expect(popup().closed).toBe(false);
  } finally {
    sent.post.mockRestore();
    await unmount();
  }
});

test("a canvas request answered after a tab switch and a newer refresh shows the item the workspace has", async () => {
  const { session, open, away, latest, popup, serve, unmount } = await editors(item);
  const first = latest();

  const sent = await requests(session, {
    isDetached: first.detach.isDetached,
  });

  try {
    const answer = await sending(sent.post, () => sent.chat("Warmer"));
    await away();
    await open("again");
    await act(() => latest().detach.open());
    serve(renamed);
    await act(() => latest().reload());
    await settle();
    expect(latest().shown).toEqual(renamed);

    const receipt = receiptFor(sent.post, "chat");
    const { feedback } = receipt.item.doc;
    serve({ ...renamed, doc: { ...renamed.doc, feedback } });
    await answer(receipt);
    await settle();
    expect(latest().shown).toMatchObject({ ...newer, doc: { ...newer.doc, feedback } });
    expect(session.item).toMatchObject(newer);
    expect(session.get("storyPick")).toMatchObject({ id: "chat", index: 0 });
    expect(popup().closed).toBe(false);
  } finally {
    sent.post.mockRestore();
    await unmount();
  }
});

/** Which copy of the video `shown` is. */
const copyOf = (shown: ItemDetail | undefined) => ({
  title: shown?.doc.title,
  created: shown?.doc.created,
  planning: shown?.planning?.revision,
});

test("an editor update answered after a tab switch leaves a newer refresh, and a recreated video's draft, as they are", async () => {
  const recreated = { ...renamed, doc: { ...renamed.doc, created: "2026-12-02" } };

  for (const refreshed of [renamed, recreated]) {
    const { session, open, away, latest, popup, serve, unmount } = await editors(item);
    const late = latest().setData;

    try {
      await away();
      await open("again");
      serve(refreshed);
      await act(() => latest().reload());
      await settle();
      await act(() => latest().detach.open());
      await act(() => session.set("message", "Unsent"));
      await act(() => late(item));
      expect(session.get("message")).toBe("Unsent");
      expect(copyOf(latest().shown)).toEqual(copyOf(refreshed));
      expect(copyOf(session.item)).toEqual(copyOf(refreshed));
      expect(popup().closed).toBe(false);
    } finally {
      await unmount();
    }
  }
});

/** The editor on a video with a production behind it, and New row from the video in it. */
async function filmRowEditors() {
  const { useDeriveFilmRow } = await import("../web/src/components/editor/film-row-button.tsx");
  const rows: Array<ReturnType<typeof useDeriveFilmRow>> = [];

  function Row({ shown }: { shown: ItemDetail }) {
    rows.push(useDeriveFilmRow(shown, { live }));

    return null;
  }

  const opened = await editors(replanned, (shown) => createElement(Row, { shown }));

  return { ...opened, canvas: opened.latest, latest: () => rows.at(-1)! };
}

test("New row answered after a tab switch shows its row in the canvas window opened since", async () => {
  const { session, canvas, open, away, popup, serve, derive, close } =
    await heldFilmRow(filmRowEditors);

  try {
    await derive(async (rowBook) => {
      await away();
      await open("again");
      await act(() => canvas().detach.open());
      serve({ ...replanned, planning: rowBook });
    });

    await settle();
    expect(popup().closed).toBe(false);
    expect(session.get("storyPick")).toEqual({ id: "made", index: 0, version: "film" });
    expect(canvas().canvasPage?.version?.id).toBe("film");
  } finally {
    await close();
  }
});

const withAlt = itemWith([page.feedback], book("v1", [version("v1"), version("alt", "v1")]));

const alt = { id: "plan", index: 0, version: "alt" };

test("an editor request accepted on another tab preserves a page picked after sending", async () => {
  const { session, latest, open, away, unmount } = await editors(withAlt);

  try {
    await act(() => session.set("storyPick", null));
    const sent = latest().editorRequest();
    await act(() => session.set("storyPick", alt));
    await away();
    await act(() => sent("plan"));
    await open("again");
    expect(latest().mainPage?.key).toBe("alt");
  } finally {
    await unmount();
  }
});

test("an editor request cannot erase an explicit page when leaving its tab closes the popup", async () => {
  const { session, latest, open, away, unmount } = await editors(withAlt);

  try {
    await act(() => session.set("storyPick", alt));
    await act(() => latest().detach.open());
    const sent = latest().editorRequest();
    await away();
    await sent("plan");
    await open("again");
    expect(latest().mainPage?.key).toBe("alt");
  } finally {
    await unmount();
  }
});

test("a planning page missing during a refresh is not a send from the video", async () => {
  const { session, latest, hold, unmount } = await editors(withAlt);

  try {
    await act(() => session.set("storyPick", alt));
    const release = hold();
    await act(async () => {
      void latest().reload();
      await latest().setData(itemWith([]));
    });
    expect(latest().mainPage).toBeUndefined();
    const sent = latest().editorRequest();
    await release();
    await act(() => sent("plan"));
    expect(latest().mainPage?.key).toBe("alt");
  } finally {
    await unmount();
  }
});

test("an answer sent from a planning version keeps it when taken while the editor opened since still loads", async () => {
  const { session, latest, open, away, hold, unmount } = await editors(withAlt);

  try {
    await act(() => session.set("storyPick", alt));
    expect(latest().mainPage?.key).toBe("alt");
    const sent = latest().editorRequest();
    await away();
    session.clearView();
    const loaded = hold();
    await open("again");
    expect(latest().shown).toBeUndefined();
    await act(() => sent("plan"));
    await loaded();
    expect(session.get("storyPick")).toBe(alt);
    expect(latest().mainPage?.key).toBe("alt");
  } finally {
    await unmount();
  }
});

test("an unchanged video selection follows an inactive tab's result only once its invalidated item reloads", async () => {
  const { itemStore } = await import("../web/src/lib/item-store.ts");
  const { session, latest, open, away, hold, serve, unmount } = await editors(item);
  const story = { ...request, id: "story", body: "/storyboard" };

  try {
    await act(() => session.set("storyPick", null));
    const sent = latest().editorRequest();
    await away();
    session.clearView();
    itemStore(item.id).expire();
    const release = hold();
    const landing = sent("story");
    const before = session.get("storyPick");
    serve(itemWith([page.feedback, story], page.book));
    await release();
    await landing;
    await open("again");
    expect(before).toBeNull();
    expect(latest().mainPage?.feedback?.id).toBe("story");
  } finally {
    await unmount();
  }
});

test("a failed refresh never switches away from the video to an unconfirmed storyboard", async () => {
  const { itemStore } = await import("../web/src/lib/item-store.ts");
  const { session, latest, away, read, unmount } = await editors(item);

  try {
    await act(() => session.set("storyPick", null));
    const sent = latest().editorRequest();
    await away();
    itemStore(item.id).expire();
    read.mockRejectedValueOnce(new Error("Offline"));
    await sent("story");
    expect(session.get("storyPick")).toBeNull();
  } finally {
    await unmount();
  }
});

test("a storyboard request sent from the video opens its result on return when taken while another tab is open", async () => {
  const { session, latest, open, away, serve, unmount } = await editors(item);
  const story = { ...request, id: "story", body: "/storyboard" };

  try {
    await act(() => session.set("storyPick", null));
    expect(latest().mainPage).toBeUndefined();
    const sent = latest().editorRequest();
    await away();
    serve(itemWith([page.feedback, story], page.book));
    await act(() => sent("story"));
    await open("again");
    expect(session.get("storyPick")).toBeUndefined();
    expect(latest().mainPage?.feedback?.id).toBe("story");

    await act(() => latest().detach.open());
    const pin = session.get("storyPick");
    expect(pin).toMatchObject({ id: "story", pinned: true });
    await act(() => latest().editorRequest()("story"));
    expect(session.get("storyPick")).toBe(pin);
  } finally {
    await unmount();
  }
});
