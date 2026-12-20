import { expect, test } from "bun:test";

import { EditorSession } from "../web/src/lib/editor-session.ts";
import { readSessions, writeSessions } from "../web/src/lib/editor-snapshot.ts";
import { scene, video } from "./cutFixtures.ts";
import { editor, episode, saving, snapshot } from "./editorTabsSupport.ts";

const live = (revision: string, id = "a") => ({
  film: video([scene(id, 30)]),
  revision,
  assets: {},
  changes: [],
  published: false,
});

test("leaving a version cancels its pending canvas jump even if the user later returns", () => {
  const session = new EditorSession();
  const pick = { id: "plan", index: 0, version: "v2" };
  session.set("storyPick", pick);
  session.set("canvasJump", "v2");
  session.set("storyPick", { ...pick, selected: [2] });
  expect(session.get("canvasJump")).toBe("v2");

  session.set("storyPick", { ...pick, version: "v3" });
  session.set("storyPick", pick);
  expect(session.get("canvasJump")).toBeUndefined();
});

test("remembering a composition notifies field listeners once per revision or presence change", () => {
  const session = new EditorSession();
  const one = live("one");
  const two = live("two");

  session.set("media", "other.mp4");

  let told = 0;
  session.subscribe(() => {
    told += 1;
  });

  session.rememberComposition(one);
  expect(told).toBe(1);

  session.rememberComposition(one);
  expect(told).toBe(1);

  session.rememberComposition(live("one"));
  expect(told).toBe(1);

  session.rememberComposition(two);
  expect(told).toBe(2);

  session.rememberComposition(live("two"));
  expect(told).toBe(2);

  session.rememberComposition(null);
  expect(told).toBe(3);

  session.rememberComposition(null);
  expect(told).toBe(3);

  session.rememberComposition(live("one", "b"));
  expect(told).toBe(4);
});

test("a session with no film yet does not notify for a first null composition", () => {
  const session = new EditorSession();
  const one = live("one");

  session.set("media", "other.mp4");

  let told = 0;
  session.subscribe(() => {
    told += 1;
  });

  session.rememberComposition(null);
  expect(told).toBe(0);

  session.rememberComposition(one);
  expect(told).toBe(1);
});

const tooLong = "x".repeat(128 * 1024 + 1);

test("filing a prompt drops empty and oversized entries without losing another cut", () => {
  const session = new EditorSession();
  session.rememberItem(episode("video"));
  session.rememberPromptDrafts(
    "shots",
    new Map([
      ["cut-3", "abc"],
      ["cut-4", "  "],
      ["cut-5", tooLong],
    ]),
  );
  session.rememberPromptDrafts("outline", new Map([["cut-1", " "]]));

  expect(session.get("storyPromptDrafts").get("shots")?.get("cut-4")).toBeUndefined();
  expect(session.get("storyPromptDrafts").get("shots")?.has("cut-5")).toBeFalse();
  expect(session.get("storyPromptDrafts").has("outline")).toBeFalse();

  const saved = writeSessions("/work", [session.snapshot()!]);
  const restored = readSessions("/work", saved)[0]!;
  const next = new EditorSession(undefined, restored);
  next.rememberItem(episode("video"));

  expect(next.get("storyPromptDrafts").get("shots")?.get("cut-3")).toBe("abc");
  expect(next.get("storyPromptDrafts").get("shots")?.size).toBe(1);
});

test("an oversized open or dismissed prompt in an old snapshot cannot discard the item's other work", () => {
  const old = snapshot("video", {
    message: "unsent chat",
    storyRequests: [["shots", { target: { selected: [1] }, text: tooLong }]],
    storyPromptDrafts: [
      [
        "shots",
        [
          ["cut-1", tooLong],
          ["cut-2", "keep"],
        ],
      ],
    ],
  });

  const json = JSON.stringify({ version: 1, workspace: "/work", items: [old] });
  const [saved] = readSessions("/work", json);

  expect(saved?.message).toBe("unsent chat");
  expect(saved?.storyRequests?.length ?? 0).toBe(0);
  expect(saved?.storyPromptDrafts).toEqual([["shots", [["cut-2", "keep"]]]]);
});

test("the last 20 edited prompts survive across pages, including a re-edited old cut", () => {
  const session = new EditorSession();
  session.rememberItem(episode("video"));

  const first = new Map([
    ["one", "first"],
    ["two", "second"],
  ]);

  session.rememberPromptDrafts("original", first);

  for (let i = 0; i < 18; i++)
    session.rememberPromptDrafts("version-" + i, new Map([["cut", String(i)]]));

  session.rememberPromptDrafts("original", new Map(first).set("one", "newest edit"));
  session.rememberPromptDrafts("another", new Map([["cut", "new version"]]));
  const drafts = session.get("storyPromptDrafts");

  expect([...drafts.values()].flatMap((page) => [...page.values()])).toHaveLength(20);
  expect(drafts.get("original")?.has("two")).toBeFalse();
  const [saved] = readSessions("/work", writeSessions("/work", [session.snapshot()!]));
  const next = new EditorSession(undefined, saved);
  next.rememberItem(episode("video"));
  expect(next.get("storyPromptDrafts").get("original")?.get("one")).toBe("newest edit");
});

test("prompt-only items survive ordinary trimming but cannot exempt unbounded items", () => {
  const session = new EditorSession();
  session.rememberItem(episode("video"));
  session.rememberPromptDrafts("shots", new Map([["cut-3", "abc"]]));

  const others = Array.from({ length: 49 }, (_, index) => snapshot(`v${index}`));
  const saved = writeSessions("/work", [session.snapshot()!, ...others]);
  const ids = readSessions("/work", saved).map((item) => item.id);

  expect(ids).toContain("video");

  const many = others.map((item) => ({
    ...item,
    storyPromptDrafts: session.snapshot()!.storyPromptDrafts!,
  }));

  const kept = readSessions("/work", writeSessions("/work", many));

  expect(kept.length).toBe(48);
  expect(kept.at(-1)?.id).toBe("v48");
});

test("large prompts cannot overflow desktop session IPC or displace unrelated edits", () => {
  const items = Array.from({ length: 24 }, (_, i) =>
    snapshot(`v${i}`, {
      message: `chat ${i}`,
      storyPromptDrafts: [["page", [["cut", "a".repeat(100 * 1024)]]]],
    }),
  );

  const saved = writeSessions("/work", items);
  expect(saved.length).toBeLessThanOrEqual(2 * 1024 * 1024);
  const restored = readSessions("/work", saved);

  expect(restored[0]?.message).toBe("chat 0");
  expect(restored.at(-1)?.storyPromptDrafts?.[0]?.[1]?.[0]?.[1].length).toBe(100 * 1024);
});

test("reload preserves global edit order when one page contains both the oldest and newest prompt", () => {
  const session = new EditorSession();
  const item = episode("video");
  session.rememberItem(item);
  session.rememberPromptDrafts("first", new Map([["old", "oldest"]]));

  for (let i = 2; i < 20; i++)
    session.rememberPromptDrafts(`p${i}`, new Map([["cut", `text ${i}`]]));

  session.rememberPromptDrafts(
    "first",
    new Map([
      ["old", "oldest"],
      ["new", "latest"],
    ]),
  );
  const [saved] = readSessions("/work", writeSessions("/work", [session.snapshot()!]));
  const next = new EditorSession(undefined, saved);
  next.rememberItem(item);
  next.rememberPromptDrafts("p21", new Map([["cut", "21"]]));
  next.rememberPromptDrafts("p22", new Map([["cut", "22"]]));
  expect(next.get("storyPromptDrafts").get("first")?.get("new")).toBe("latest");
  expect(next.get("storyPromptDrafts").has("p2")).toBeFalse();
});

test("IPC trimming drops dismissed prompts before an older open request", () => {
  const open = snapshot("open", {
    storyRequests: [["page", { target: { selected: [1] }, text: "still editing" }]],
  });

  const dismissed = Array.from({ length: 17 }, (_, i) =>
    snapshot(`v${i}`, { storyPromptDrafts: [["page", [["cut", "a".repeat(131072)]]]] }),
  );

  const json = writeSessions("/work", [open, ...dismissed]);
  expect(json.length).toBeLessThanOrEqual(2 * 1024 * 1024);
  expect(readSessions("/work", json)[0]?.storyRequests?.[0]?.[1].text).toBe("still editing");
});

test("live prompt eviction clears its indicator but leaves other unsent work alone", () => {
  const { sessions } = saving();
  const first = editor(sessions, "first");
  const second = editor(sessions, "second");
  const drafts = new Map([["cut", "unsent"]]);
  first.rememberPromptDrafts("page", drafts);
  second.set("message", "keep my chat");
  second.rememberPromptDrafts("page", drafts);

  for (let i = 0; i < 48; i++) editor(sessions, `next${i}`).rememberPromptDrafts("page", drafts);

  expect(sessions.drafts().has("first")).toBeFalse();
  expect(first.get("storyPromptDrafts").size).toBe(0);
  expect(second.get("storyPromptDrafts").size).toBe(0);
  expect(second.get("message")).toBe("keep my chat");
  expect(sessions.drafts().has("second")).toBeTrue();
});

test("opposite cut orders with different text keep the older draft after accepting the newest", () => {
  const item = episode("video");
  const ab = '[["A","B"],null,null,null]';
  const ba = '[["B","A"],null,null,null]';

  const old = snapshot(item.id, {
    created: item.doc.created,
    storyPromptDrafts: [
      [
        "page",
        [
          [ab, "new"],
          [ba, "old"],
        ],
      ],
    ],
    storyPromptOrder: [
      ["page", ba],
      ["page", ab],
    ],
    storyRequests: [["page", { target: { selected: [1, 2], shotIds: ["B", "A"] }, text: "old" }]],
  });

  const [restored] = readSessions("/work", writeSessions("/work", [old]));
  const session = new EditorSession(undefined, restored);
  session.rememberItem(item);
  expect(session.get("storyPromptDrafts").get("page")?.get(ab)).toBe("new");
  session.acceptPrompt("page", ab, "new");
  const [remaining] = readSessions("/work", writeSessions("/work", [session.snapshot()!]));
  expect(remaining?.storyPromptDrafts).toEqual([["page", [[ab, "old"]]]]);
});

test("acceptance removes a legacy cut-order copy only once its text matches the sent edit", () => {
  const session = new EditorSession();
  session.rememberItem(episode("video"));
  const ab = '[["A","B"],null,null,null]';
  const ba = '[["B","A"],null,null,null]';

  const drafts = new Map([
    [ba, "same"],
    [ab, "different"],
  ]);

  session.rememberPromptDrafts("page", drafts);
  session.rememberPromptDrafts("page", drafts.set(ab, "same"));
  session.acceptPrompt("page", ab, "same");
  expect(session.draft).toBeFalse();
});
