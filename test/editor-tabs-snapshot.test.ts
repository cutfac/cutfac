import { describe, expect, test } from "bun:test";

import {
  readSessions,
  readTabRoutes,
  readTabs,
  writeSessions,
} from "../web/src/lib/editor-snapshot.ts";
import { snapshot } from "./editorTabsSupport.ts";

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
