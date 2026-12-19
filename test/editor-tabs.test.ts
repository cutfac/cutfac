import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import type { Feedback, ItemDetail } from "../web/src/api.ts";
import { EditorSessions } from "../web/src/lib/editor-sessions.ts";
import {
  readSessions,
  readTabRoutes,
  readTabs,
  writeSessions,
  type EditorSnapshot,
} from "../web/src/lib/editor-snapshot.ts";
import {
  MAX_TABS,
  NO_TABS,
  closeTab,
  keepOnly,
  nthTab,
  openTab,
  restoreTabs,
  stepTab,
  tabMark,
  tabRoute,
  trimTabs,
  type TabMark,
} from "../web/src/lib/editor-tabs.ts";
import type { ItemWork } from "../web/src/lib/work.ts";

const feedback: Feedback = {
  id: "req",
  at: "2026-10-01T00:00:00.000Z",
  author: "user",
  body: "request",
  media: "clip.mp4",
  status: "open",
};

describe("editor tabs", () => {
  test("opening a new route appends and activates it, and reopening updates its route", () => {
    const one = openTab(NO_TABS, "news", () => false);

    expect(one.ids).toEqual(["news"]);
    const two = openTab(one, "other", () => false);

    expect(two.ids).toEqual(["news", "other"]);
    expect(two.seen.get("other")).toBeGreaterThan(two.seen.get("news") ?? 0);

    const scene = "news/edits/scenes/abcdef12/1";
    const moved = openTab(two, scene, () => false);

    expect(moved.ids).toEqual(["news", "other"]);
    expect(tabRoute(moved, "news")).toBe(scene);
    expect(moved.seen.get("news")).toBeGreaterThan(moved.seen.get("other") ?? 0);
  });

  test("opening a ninth tab evicts the least recently activated quiet tab, not the first in the strip", () => {
    let tabs = NO_TABS;

    for (let i = 1; i <= MAX_TABS; i++) tabs = openTab(tabs, `v${i}`, () => false);
    tabs = openTab(tabs, "v1", () => false);

    const ninth = openTab(tabs, "v9", () => false);

    expect(ninth.ids).not.toContain("v2");
    expect(ninth.ids).toContain("v1");
    expect(ninth.ids).toContain("v9");
    expect(ninth.ids).toHaveLength(MAX_TABS);
  });

  test("trimTabs drops the oldest quiet tabs until the cap and keeps the same object otherwise", () => {
    const tabs = restoreTabs(["v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9"]);

    expect(trimTabs(tabs, () => true)).toBe(tabs);

    const trimmed = trimTabs(tabs, () => false);

    expect(trimmed.ids).toEqual(["v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9"]);
  });

  test("a kept tab is never evicted for a new one", () => {
    let tabs = NO_TABS;

    for (let i = 1; i <= MAX_TABS; i++) tabs = openTab(tabs, `v${i}`, () => false);

    const next = openTab(tabs, "v9", (id) => id === "v1" || id === "v2");

    expect(next.ids).not.toContain("v3");
    expect(next.ids).toEqual(expect.arrayContaining(["v1", "v2", "v9"]));
  });

  test("when every other tab is kept the strip exceeds the cap", () => {
    let tabs = NO_TABS;

    for (let i = 1; i <= MAX_TABS; i++) tabs = openTab(tabs, `v${i}`, () => false);

    const next = openTab(tabs, "v9", () => true);

    expect(next.ids).toHaveLength(MAX_TABS + 1);
    expect(next.ids).toContain("v9");
  });

  test("closing a tab picks the right neighbour, else the left, else none", () => {
    let tabs = NO_TABS;

    for (const id of ["a", "b", "c"]) tabs = openTab(tabs, id, () => false);

    const middle = closeTab(tabs, "b");

    expect(middle.next).toEqual(Option.some("c"));
    expect(middle.tabs.ids).toEqual(["a", "c"]);

    const last = closeTab(tabs, "c");

    expect(last.next).toEqual(Option.some("b"));

    const only = closeTab(
      openTab(NO_TABS, "a", () => false),
      "a",
    );

    expect(only.next).toEqual(Option.none());
    expect(only.tabs.ids).toEqual([]);

    const unknown = closeTab(tabs, "missing");

    expect(unknown.tabs).toBe(tabs);
    expect(unknown.next).toEqual(Option.none());
  });

  test("closing a tab names its neighbour's last route", () => {
    const tabs = openTab(
      openTab(NO_TABS, "a", () => false),
      "b",
      () => false,
    );

    const scene = "b/edits/scenes/abcdef12/2";
    const routed = openTab(tabs, scene, () => false);

    expect(closeTab(routed, "a").next).toEqual(Option.some(scene));
  });

  test("keepOnly returns the same tabs when nothing is removed", () => {
    const tabs = openTab(
      openTab(NO_TABS, "a", () => false),
      "b",
      () => false,
    );

    expect(keepOnly(tabs, () => true)).toBe(tabs);

    const trimmed = keepOnly(tabs, (id) => id === "b");

    expect(trimmed.ids).toEqual(["b"]);
    expect(trimmed.seen.has("a")).toBeFalse();
    expect(trimmed.routes.has("a")).toBeFalse();
  });

  test("tab marks map each kind of work", () => {
    const cases: ReadonlyArray<readonly [ItemWork, Option.Option<TabMark>]> = [
      [{ kind: "working" }, Option.some("working")],
      [{ kind: "rendering", share: Option.none() }, Option.some("working")],
      [{ kind: "approval" }, Option.some("waiting")],
      [{ kind: "question" }, Option.some("waiting")],
      [{ kind: "versions", request: feedback, labels: ["v1"] }, Option.some("review")],
      [{ kind: "result", request: feedback }, Option.some("review")],
      [{ kind: "halted", request: feedback }, Option.some("failed")],
      [{ kind: "renderFailed" }, Option.some("failed")],
      [{ kind: "quiet" }, Option.none()],
    ];

    for (const [work, mark] of cases) expect(tabMark(work)).toEqual(mark);
  });

  test("stepping wraps through the tab routes and nth picks 1-based routes", () => {
    let tabs = NO_TABS;

    for (const id of ["a", "b", "c"]) tabs = openTab(tabs, id, () => false);

    expect(stepTab(tabs, "c", 1)).toEqual(Option.some("a"));
    expect(stepTab(tabs, "a", -1)).toEqual(Option.some("c"));
    expect(stepTab(tabs, "b", -1)).toEqual(Option.some("a"));
    expect(stepTab(tabs, "missing", 1)).toEqual(Option.none());
    expect(nthTab(tabs, 2)).toEqual(Option.some("b"));
    expect(nthTab(tabs, 0)).toEqual(Option.none());
    expect(nthTab(tabs, 4)).toEqual(Option.none());
  });

  test("restoring tabs dedupes saved ids and keeps their order", () => {
    const tabs = restoreTabs(["b", "a", "b", "c/edits/scenes/abcdef12/1"]);

    expect(tabs.ids).toEqual(["b", "a", "c"]);
    expect(tabs.seen.get("b") ?? 0).toBeLessThan(tabs.seen.get("a") ?? 0);
    expect(tabs.seen.get("a") ?? 0).toBeLessThan(tabs.seen.get("c") ?? 0);
  });

  test("restoring tabs keeps only saved routes for restored ids that start with the id", () => {
    const tabs = restoreTabs(
      ["a", "b"],
      [
        ["a", "a/edits/scenes/abcdef12/1"],
        ["b", "c/edits/scenes/abcdef12/1"],
        ["x", "x/edits/scenes/abcdef12/1"],
        ["b", "other"],
        ["b", "b/edits/scenes/abcdef12/2"],
      ],
    );

    expect(tabRoute(tabs, "a")).toBe("a/edits/scenes/abcdef12/1");
    expect(tabRoute(tabs, "b")).toBe("b/edits/scenes/abcdef12/2");
    expect(tabs.routes.has("x")).toBeFalse();
  });
});

const snapshot = (id: string, extra: Partial<EditorSnapshot> = {}): EditorSnapshot => ({
  id,
  time: 0,
  muted: false,
  target: {},
  loop: true,
  tab: "chat",
  message: "",
  versions: 1,
  boxMessage: "",
  boxVersions: 1,
  attachments: [],
  boxAttachments: [],
  history: false,
  ...extra,
});

const episode = (id: string, created = "2026-10-01"): ItemDetail => ({
  id,
  dir: `items/${id}`,
  running: false,
  media: [],
  references: [],
  docs: {},
  doc: { title: id, status: "drafting", sources: [], sessions: {}, feedback: [], created },
  history: { cursor: 0, entries: [], versions: [], heads: {} },
  updatedAt: 0,
});

const editor = (sessions: EditorSessions, id: string, route = id) => {
  const session = sessions.open(route);

  session.rememberItem(episode(id));
  sessions.activate(route);

  return session;
};

const saving = () => {
  const written = { json: "" };

  const sessions = new EditorSessions("/work", null, (value) => {
    written.json = value;
  });

  return { sessions, written };
};

describe("editor tabs snapshot", () => {
  test("tabs round-trip through the envelope, and old or foreign envelopes read none", () => {
    const saved = writeSessions("/work", [snapshot("a")], ["a", "b"]);

    expect(readTabs("/work", saved)).toEqual(["a", "b"]);

    const old = JSON.stringify({ version: 1, workspace: "/work", items: [snapshot("a")] });

    expect(readTabs("/work", old)).toEqual([]);
    expect(readSessions("/work", old).map((item) => item.id)).toEqual(["a"]);
    expect(readTabs("/other", saved)).toEqual([]);
    expect(readTabs("/work", null)).toEqual([]);
    expect(readTabs("/work", "not json")).toEqual([]);
  });

  test("tab routes round-trip only for saved tabs and drop routes outside their id", () => {
    const scene = "a/edits/scenes/abcdef12/1";

    const saved = writeSessions(
      "/work",
      [snapshot("a")],
      ["a", "b"],
      [
        ["a", scene],
        ["b", "c/edits/scenes/abcdef12/1"],
        ["missing", "missing/edits/scenes/abcdef12/1"],
        ["b", "other"],
      ],
    );

    expect(readTabRoutes("/work", saved)).toEqual([["a", scene]]);

    const raw = JSON.stringify({
      version: 1,
      workspace: "/work",
      items: [],
      tabs: ["a"],
      routes: [
        ["a", scene],
        ["a", "b/edits/scenes/abcdef12/1"],
        ["x", "x/edits/scenes/abcdef12/1"],
      ],
    });

    expect(readTabRoutes("/work", raw)).toEqual([["a", scene]]);
  });

  test("an open tab's snapshot survives the 48-item trim", () => {
    const items = Array.from({ length: 50 }, (_, index) => snapshot(`v${index}`));

    const saved = writeSessions("/work", items, ["v0"]);
    const kept = readSessions("/work", saved).map((item) => item.id);

    expect(kept).toContain("v0");
    expect(kept).not.toContain("v1");
    expect(kept).toHaveLength(49);
    expect(kept.slice(1)).toEqual(items.slice(2).map((item) => item.id));
  });
});

describe("EditorSessions tabs", () => {
  test("closing a tab drops its session and reopens it from the snapshot", async () => {
    const { sessions, written } = saving();
    const first = editor(sessions, "news");

    first.set("message", "Unsent");

    expect(sessions.closeTab("news")).toEqual(Option.none());
    expect(sessions.tabs().ids).toEqual([]);

    const reopened = sessions.open("news");

    expect(reopened).not.toBe(first);
    expect(reopened.waiting()).toBeTrue();
    reopened.rememberItem(episode("news"));
    expect(reopened.get("message")).toBe("Unsent");
    await Promise.resolve();
    expect(JSON.parse(written.json).tabs).toEqual([]);
  });

  test("a new EditorSessions restores the tab list from the written envelope", async () => {
    const { sessions, written } = saving();

    editor(sessions, "news");
    editor(sessions, "other");
    await Promise.resolve();

    const restored = new EditorSessions("/work", written.json);

    expect(restored.tabs().ids).toEqual(["news", "other"]);
    expect(restored.tabs().seen.get("other")).toBeGreaterThan(
      restored.tabs().seen.get("news") ?? 0,
    );
  });

  test("a saved envelope restores an inactive tab on its saved route", async () => {
    const { sessions, written } = saving();
    const scene = "news/edits/scenes/abcdef12/1";

    editor(sessions, "news", scene);
    editor(sessions, "other");
    await Promise.resolve();

    const restored = new EditorSessions("/work", written.json);

    expect(restored.tabs().ids).toEqual(["news", "other"]);
    expect(tabRoute(restored.tabs(), "news")).toBe(scene);
    expect(tabRoute(restored.tabs(), "other")).toBe("other");
  });

  test("an old envelope without routes restores tabs on their item routes", () => {
    const old = JSON.stringify({
      version: 1,
      workspace: "/work",
      items: [snapshot("a")],
      tabs: ["a", "b"],
    });

    const restored = new EditorSessions("/work", old);

    expect(restored.tabs().ids).toEqual(["a", "b"]);
    expect(tabRoute(restored.tabs(), "a")).toBe("a");
    expect(tabRoute(restored.tabs(), "b")).toBe("b");
  });

  test("eviction drops the evicted video's session", () => {
    const sessions = new EditorSessions();

    sessions.markBusy(new Set());
    const first = editor(sessions, "v1");

    first.set("loop", false);

    for (let i = 2; i <= MAX_TABS; i++) editor(sessions, `v${i}`);
    editor(sessions, "v9");

    expect(sessions.tabs().ids).not.toContain("v1");

    const reopened = sessions.open("v1");

    expect(reopened).not.toBe(first);
    expect(reopened.waiting()).toBeTrue();
    reopened.rememberItem(episode("v1"));
    expect(reopened.get("loop")).toBeFalse();
  });

  test("a draft made on a scene route keeps its video's tab", () => {
    const sessions = new EditorSessions();

    sessions.markBusy(new Set());
    const scene = "v2/edits/scenes/abcdef12/1";
    const drafted = editor(sessions, "v2", scene);

    drafted.set("message", "Unsent on a scene");

    for (const id of ["v1", "v3", "v4", "v5", "v6", "v7", "v8"]) editor(sessions, id);
    editor(sessions, "v9");

    expect(sessions.tabs().ids).toContain("v2");
    expect(sessions.tabs().ids).not.toContain("v1");
  });

  test("a marked-busy or draft-holding tab is kept when the cap is reached", () => {
    const sessions = new EditorSessions();
    const second = editor(sessions, "v2");

    second.set("message", "Draft");
    editor(sessions, "v1");

    for (let i = 3; i <= MAX_TABS; i++) editor(sessions, `v${i}`);

    sessions.markBusy(new Set(["v1"]));
    editor(sessions, "v9");

    expect(sessions.tabs().ids).toEqual(expect.arrayContaining(["v1", "v2", "v9"]));
    expect(sessions.tabs().ids).not.toContain("v3");
  });

  test("a late write from a session that left after a reopen is ignored", async () => {
    const { sessions, written } = saving();
    const old = editor(sessions, "v1");

    old.set("message", "Old draft");
    sessions.closeTab("v1");
    const fresh = sessions.open("v1");

    fresh.rememberItem(episode("v1"));
    fresh.set("message", "");
    fresh.set("loop", false);
    old.set("message", "Late old draft");
    expect(sessions.drafts().has("v1")).toBeFalse();
    await Promise.resolve();

    const restored = new EditorSessions("/work", written.json).open("v1");

    restored.rememberItem(episode("v1"));
    expect(restored.get("message")).toBe("");
    expect(restored.get("loop")).toBeFalse();
  });

  test("a late write after close is still saved", async () => {
    const { sessions, written } = saving();
    const old = editor(sessions, "v1");

    sessions.closeTab("v1");
    old.set("message", "Flush on unmount");
    await Promise.resolve();

    const restored = new EditorSessions("/work", written.json).open("v1");

    restored.rememberItem(episode("v1"));
    expect(restored.get("message")).toBe("Flush on unmount");
  });

  test("tabs do not evict before the first markBusy and trim once on it, respecting marks", () => {
    const sessions = new EditorSessions();

    sessions.activate("v1");
    sessions.activate("v2");

    for (let i = 3; i <= 9; i++) sessions.activate(`v${i}`);

    expect(sessions.tabs().ids).toHaveLength(MAX_TABS + 1);

    sessions.markBusy(new Set(["v2"]));
    expect(sessions.tabs().ids).toHaveLength(MAX_TABS);
    expect(sessions.tabs().ids).toContain("v2");
    expect(sessions.tabs().ids).toContain("v9");
    expect(sessions.tabs().ids).not.toContain("v1");

    sessions.markBusy(new Set());
    expect(sessions.tabs().ids).toHaveLength(MAX_TABS);
  });

  test("activating a scene route drops its video's other cached scenes but keeps the item route", () => {
    const sessions = new EditorSessions();
    const item = sessions.open("news");
    const first = sessions.open("news/edits/scenes/abcdef12/1");
    const second = sessions.open("news/edits/scenes/abcdef12/2");

    sessions.activate("news/edits/scenes/abcdef12/1");

    expect(sessions.open("news/edits/scenes/abcdef12/1")).toBe(first);
    expect(sessions.open("news")).toBe(item);
    expect(sessions.open("news/edits/scenes/abcdef12/2")).not.toBe(second);
  });

  test("tabs return the same reference until a tab changes", () => {
    const sessions = new EditorSessions();

    sessions.activate("news");
    const tabs = sessions.tabs();

    sessions.markBusy(new Set(["news"]));
    expect(sessions.tabs()).toBe(tabs);

    sessions.activate("other");
    expect(sessions.tabs()).not.toBe(tabs);
  });
});
