import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import type { Feedback } from "../web/src/api.ts";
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
