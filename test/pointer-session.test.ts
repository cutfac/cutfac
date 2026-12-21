import { expect, test } from "bun:test";

import type { ItemPointer } from "../web/src/api.ts";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import { EditorSessions } from "../web/src/lib/editor-sessions.ts";
import { readSessions } from "../web/src/lib/editor-snapshot.ts";
import { requestPointers } from "../web/src/lib/pointer-draft.ts";
import { editor, episode, saving, snapshot } from "./editorTabsSupport.ts";

const teaser: ItemPointer = { kind: "item", item: { id: "teaser", created: "2026-11-01" } };

const recap: ItemPointer = { kind: "item", item: { id: "recap" } };

const outro: ItemPointer = { kind: "item", item: { id: "outro", created: "2026-11-05" } };

test("a draft holding only attached videos keeps its tab and survives closing, old tabs and a restart", async () => {
  const { sessions, written } = saving();
  const first = editor(sessions, "v1");
  const attached = [{ token: "t1", pointer: teaser }];

  first.set("pointers", attached);
  expect([first.draft, sessions.drafts().has("v1")]).toEqual([true, true]);
  sessions.closeTab("v1");

  for (let i = 0; i < 50; i++) editor(sessions, `other-${i}`);
  await Promise.resolve();

  const restarted = new EditorSessions("/work", written.json);
  const reopened = restarted.open("v1");

  reopened.rememberItem(episode("v1"));
  expect([restarted.drafts().has("v1"), reopened.get("pointers")]).toEqual([true, attached]);

  const view = readSessions("/work", written.json).find((saved) => saved.id === "v1");
  const recreated = new EditorSession(undefined, view);
  const older = new EditorSession(undefined, snapshot("v2", { created: "2026-10-01" }));

  recreated.rememberItem(episode("v1", "2026-12-20"));
  older.rememberItem(episode("v2"));
  expect([recreated.get("pointers"), older.get("pointers")]).toEqual([[], []]);
});

for (const scenario of ["reopened", "reopened, still loading", "closed"] as const) {
  test(`late acceptance removes only the chips its request took: ${scenario}`, async () => {
    const { sessions, written } = saving();
    const sender = editor(sessions, "v1");
    const sentRecap = { token: "sent-recap", pointer: recap };
    const readded = { token: "readded", pointer: teaser };
    const later = { token: "later", pointer: outro };

    const sent = {
      id: "v1",
      created: episode("v1").doc.created,
      pointerTokens: ["sent-teaser", "sent-recap"],
    };

    sender.set("pointers", [{ token: "sent-teaser", pointer: teaser }, sentRecap]);
    sender.set("pointers", (current) => current.slice(1));
    sender.set("pointers", (current) => [...current, readded]);
    sessions.closeTab("v1");

    const reopened = scenario === "closed" ? undefined : sessions.open("v1");

    if (scenario === "reopened") {
      reopened?.rememberItem(episode("v1"));
      expect(reopened?.get("pointers")).toEqual([sentRecap, readded]);
      reopened?.set("pointers", (current) => [...current, later]);
    }

    sender.acceptPrompt("", undefined, undefined, sent);

    if (scenario === "reopened, still loading") reopened?.rememberItem(episode("v1"));

    await Promise.resolve();

    const kept = scenario === "reopened" ? [readded, later] : [readded];
    const saved = readSessions("/work", written.json).find((view) => view.id === "v1");

    expect(saved?.pointers).toEqual(kept);

    if (reopened) expect(reopened.get("pointers")).toEqual(kept);
  });
}

const part = (key: string): ItemPointer => ({
  ...teaser,
  part: { key, revision: "saved", timecode: 3, end: 5 },
});

/** `pointer` as a send left it, its part's frame staged. */
const staged = (pointer: ItemPointer): ItemPointer => ({
  ...pointer,
  part: { ...pointer.part!, frame: "f".repeat(32) },
});

test("a draft read back from storage holds each attachment once, five at most, and no staged frame", () => {
  const saved = [staged(part("a")), part("a"), teaser, staged(part("b")), recap, teaser, outro];
  const extra: ItemPointer = { kind: "item", item: { id: "extra" } };

  const session = new EditorSession(
    undefined,
    snapshot("v1", {
      created: episode("v1").doc.created,
      pointers: [...saved, extra].map((pointer, index) => ({ token: `t${index}`, pointer })),
    }),
  );

  session.rememberItem(episode("v1"));
  expect(requestPointers(session.get("pointers"))).toEqual([
    part("a"),
    teaser,
    part("b"),
    recap,
    outro,
  ]);
});

test("no staged frame is written, for a video open now or one not opened since the restart", async () => {
  const restored = JSON.stringify({
    version: 1,
    workspace: "/work",
    items: [snapshot("old", { pointers: [{ token: "t0", pointer: staged(part("a")) }] })],
    tabs: [],
  });

  const written = { json: "" };

  const sessions = new EditorSessions("/work", restored, (json) => {
    written.json = json;
  });

  editor(sessions, "v1").set("pointers", [{ token: "t1", pointer: staged(part("b")) }]);
  await Promise.resolve();

  expect(
    readSessions("/work", written.json).map((view) => [
      view.id,
      requestPointers(view.pointers ?? []),
    ]),
  ).toEqual([
    ["old", [part("a")]],
    ["v1", [part("b")]],
  ]);
});
