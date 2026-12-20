import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import { EditorSessions } from "../web/src/lib/editor-sessions.ts";
import { MAX_TABS, tabRoute } from "../web/src/lib/editor-tabs.ts";
import { editor, episode, saving, snapshot } from "./editorTabsSupport.ts";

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

  test("restoring mixed routes drops corrupt destinations and keeps valid tabs in order", () => {
    const scene = "series/news/edits/scenes/abcdef12/2";

    const saved = JSON.stringify({
      version: 1,
      workspace: "/work",
      items: [],
      tabs: ["series/news", "intro", "", "credits", "other"],
      routes: [
        ["series/news", scene],
        ["intro", "intro/garbage"],
        ["", ""],
        ["credits", "credits/edits/scenes/abcdef12/1/extra"],
        ["other", "other"],
        ["series/news", "series/news/extra/edits/scenes/abcdef12/2"],
      ],
    });

    const tabs = new EditorSessions("/work", saved).tabs();

    expect([...tabs.routes]).toEqual([
      ["series/news", scene],
      ["other", "other"],
    ]);
    expect(tabs.ids.map((id) => tabRoute(tabs, id))).toEqual([scene, "intro", "credits", "other"]);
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

  test("opening a video as a background tab adds it to the strip and saves it, without leaving the current one", async () => {
    const { sessions, written } = saving();
    const current = editor(sessions, "late");
    let told = 0;

    sessions.subscribe(() => {
      told += 1;
    });

    sessions.openInBackground("profile");
    await Promise.resolve();

    expect(sessions.tabs().ids).toEqual(["late", "profile"]);
    expect(told).toBe(1);
    expect(JSON.parse(written.json).tabs).toEqual(["late", "profile"]);
    expect(sessions.open("late")).toBe(current);
  });

  test("a background tab never evicts the video the user is still on", () => {
    const sessions = new EditorSessions();

    sessions.markBusy(new Set());
    let active = editor(sessions, "v1");

    for (let i = 2; i <= MAX_TABS; i++) active = editor(sessions, `v${i}`);

    for (let i = MAX_TABS + 1; i < MAX_TABS * 2; i++) sessions.openInBackground(`v${i}`);

    expect(sessions.tabs().ids).toContain(`v${MAX_TABS}`);

    sessions.openInBackground(`v${MAX_TABS * 2}`);

    expect(sessions.tabs().ids).toContain(`v${MAX_TABS}`);
    expect(sessions.tabs().ids).not.toContain(`v${MAX_TABS + 1}`);
    expect(sessions.open(`v${MAX_TABS}`)).toBe(active);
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
